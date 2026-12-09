import { Router } from 'express';
import type {
  EgradxProbeMissedRuns, EgradxProbePartial, EgradxProbeResult, EgradxProbeResultHandler, EgradxProbeRunFile,
} from '@babulvaibhav/egradx-probe-service';
import { workDto } from '@babulvaibhav/egradx-probe-service/express';
import { caller, invalidRequest, queryParam, route } from './http.js';
import { organizationOf, type Oim } from './oim.js';

/** The most records kept; the oldest go first. */
const LIMIT = 10_000;

/** One delivery as the handler recorded it: every field in every record, in the Java backend's order, null when the kind lacks it. */
export interface ProbeDemoRecord {
  kind: 'partial' | 'finished' | 'missed';
  script: string;
  workId: string;
  runId: string | null;
  sequence: number | null;
  status: string | null;
  result: unknown;
  data: unknown;
  files: { fileId: string; name: string; storedFileId: string | null; error: string | null }[];
  count: number | null;
  reason: string | null;
  attempt: number;
}

/**
 * OIM's showcase result handler (docs/probe/phase-5-design.md), as the Java backend's ProbeDemoResults: the catch-all,
 * for every script without a handler of its own. It only records what it was handed, in memory, for
 * GET /api/v1/probe-demo/results; a real application would act on each result instead.
 *
 * The failing switch: while a script is marked failing (PUT /api/v1/probe-demo/failing/{script}) the handler throws for
 * it, so the hub retries and then parks its results.
 */
export class ProbeDemoResults implements EgradxProbeResultHandler {
  readonly #records: { organizationId: string; record: ProbeDemoRecord }[] = [];
  readonly #failing = new Set<string>();

  partial(partial: EgradxProbePartial): void {
    this.#failIfSwitchedOn(partial.script);
    this.#add(partial.organizationId, { ...base('partial', partial.script, partial.workId, partial.runId, partial.attempt),
      sequence: partial.sequence, data: partial.data ?? null, files: files(partial.files) });
  }

  finished(result: EgradxProbeResult): void {
    this.#failIfSwitchedOn(result.script);
    this.#add(result.organizationId, { ...base('finished', result.script, result.workId, result.runId, result.attempt),
      status: result.status, result: result.result ?? null, files: files(result.files) });
  }

  missed(missed: EgradxProbeMissedRuns): void {
    this.#failIfSwitchedOn(missed.script);
    this.#add(missed.organizationId, { ...base('missed', missed.script, missed.workId, null, missed.attempt),
      count: missed.count, reason: missed.reason });
  }

  /** What was recorded for the organization, oldest first; only one work's when `workId` is given. */
  recorded(organizationId: string, workId: string | null): ProbeDemoRecord[] {
    return this.#records.filter((r) => r.organizationId === organizationId && (!workId || r.record.workId === workId)).map((r) => r.record);
  }

  /** Turns the failing switch on or off for one script (names match without regard to case). */
  setFailing(script: string, fail: boolean): void {
    if (fail) {
      this.#failing.add(script.toLowerCase());
    } else {
      this.#failing.delete(script.toLowerCase());
    }
  }

  #failIfSwitchedOn(script: string): void {
    if (script && this.#failing.has(script.toLowerCase())) {
      throw new Error(`The probe demo handler is switched to fail for script '${script}'`);
    }
  }

  #add(organizationId: string, record: ProbeDemoRecord): void {
    this.#records.push({ organizationId, record });
    if (this.#records.length > LIMIT) {
      this.#records.splice(0, this.#records.length - LIMIT);
    }
  }
}

function base(kind: ProbeDemoRecord['kind'], script: string, workId: string, runId: string | null, attempt: number): ProbeDemoRecord {
  return { kind, script, workId, runId, sequence: null, status: null, result: null, data: null, files: [], count: null, reason: null, attempt };
}

const files = (list: EgradxProbeRunFile[] | null | undefined) =>
  (list ?? []).map((f) => ({ fileId: f.fileId, name: f.name, storedFileId: f.storedFileId ?? null, error: f.error ?? null }));

/**
 * /v1/probe-demo, as the Java backend's ProbeDemoController: what the showcase handler received, its failing switch, and
 * work OIM sends from its own code. Reading needs egradx.probe.view, the switch and sending egradx.probe.manage.
 */
export function probeDemoRoutes(oim: Oim): Router {
  const router = Router();
  const demo = oim.probeDemo;

  router.get('/v1/probe-demo/results', route(async (request, response) => {
    caller();
    const workId = queryParam(request, 'workId', 'uuid');
    const organizationId = organizationOf(caller('egradx.probe.view'));
    response.json(demo.recorded(organizationId, workId));
  }));

  const toggle = (fail: boolean) => route(async (request, response) => {
    caller();
    organizationOf(caller('egradx.probe.manage'));
    demo.setFailing(String(request.params.script), fail);
    response.status(204).end();
  });
  router.put('/v1/probe-demo/failing/:script', toggle(true));
  router.delete('/v1/probe-demo/failing/:script', toggle(false));

  /*
   * Sends device-info, one of the scripts OIM ships in the Java backend's src/main/resources/probe-scripts (the folder
   * every backend reads), to one probe, from OIM's own code: the work is sent by the application (audited as the system
   * actor `application`), by the script's name, with the defaults its device-info.json gives. The person calling needs
   * egradx.probe.manage to reach this endpoint; the send itself checks no permission, only that the probe is in the
   * organization.
   */
  router.post('/v1/probe-demo/collect-device-info', route(async (request, response) => {
    caller();
    const probeId = queryParam(request, 'probeId', 'uuid');
    if (probeId === null) {
      throw invalidRequest("Required request parameter 'probeId' for method parameter type UUID is not present");
    }
    const organizationId = organizationOf(caller('egradx.probe.manage'));
    // docs:region send-work-from-code
    const sent = await oim.probes.work.send(organizationId, {
      probeId, script: 'device-info', correlation: 'oim:collect-device-info' });
    // docs:end
    response.status(201).json(workDto(sent));
  }));
  return router;
}
