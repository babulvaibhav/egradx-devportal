"""OIM's showcase result handler for what probes report (docs/probe/phase-5-design.md), as the Java backend's
ProbeDemoResults, and /v1/probe-demo, as its ProbeDemoController.

The handler is the catch-all, for every script without a handler of its own. It only records what it was handed, in
memory, for ``GET /api/v1/probe-demo/results``; a real application would act on each result instead. While a script is
marked failing (``PUT /api/v1/probe-demo/failing/{script}``) the handler raises for it, so the hub retries and then
parks its results."""

import threading
from collections import deque
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import Response

from egradx.probe_service import WorkRequest
from egradx.probe_service.fastapi import work_json
from egradx.probe_service.results import EgradxProbeMissedRuns, EgradxProbePartial, EgradxProbeResult, EgradxProbeRunFile

from .http import OimJSONResponse, business, caller, invalid_request, ok, query_param
from .oim import Oim, organization_of

# The most records kept; the oldest go first.
LIMIT = 10_000


def _files(files: list[EgradxProbeRunFile] | None) -> list[dict[str, Any]]:
    return [{"fileId": f.file_id, "name": f.name, "storedFileId": f.stored_file_id, "error": f.error} for f in files or []]


def _record(kind: str, script: str, work_id: str, run_id: str | None, attempt: int) -> dict[str, Any]:
    """Every record has the same fields, in the same order, in all three backends; those a kind lacks are None."""
    return {"kind": kind, "script": script, "workId": work_id, "runId": run_id, "sequence": None, "status": None, "result": None,
            "data": None, "files": [], "count": None, "reason": None, "attempt": attempt}


class ProbeDemoResults:
    """The catch-all result handler: records each delivery, or raises while its script is switched to fail."""

    def __init__(self) -> None:
        self._records: deque[tuple[str, dict[str, Any]]] = deque(maxlen=LIMIT)
        self._failing: set[str] = set()
        self._lock = threading.Lock()

    def partial(self, partial: EgradxProbePartial) -> None:
        self._fail_if_switched_on(partial.script)
        record = _record("partial", partial.script, partial.work_id, partial.run_id, partial.attempt)
        record.update(sequence=partial.sequence, data=partial.data, files=_files(partial.files))
        self._add(partial.organization_id, record)

    def finished(self, result: EgradxProbeResult) -> None:
        self._fail_if_switched_on(result.script)
        record = _record("finished", result.script, result.work_id, result.run_id, result.attempt)
        record.update(status=result.status, result=result.result, files=_files(result.files))
        self._add(result.organization_id, record)

    def missed(self, missed: EgradxProbeMissedRuns) -> None:
        self._fail_if_switched_on(missed.script)
        record = _record("missed", missed.script, missed.work_id, None, missed.attempt)
        record.update(count=missed.count, reason=missed.reason)
        self._add(missed.organization_id, record)

    def recorded(self, organization_id: str, work_id: str | None) -> list[dict[str, Any]]:
        """What was recorded for the organization, oldest first; only one work's when ``work_id`` is given."""
        with self._lock:
            return [record for organization, record in self._records
                    if organization == organization_id and (work_id is None or record["workId"] == work_id)]

    def set_failing(self, script: str, fail: bool) -> None:
        """Turns the failing switch on or off for one script (names match without regard to case)."""
        with self._lock:
            if fail:
                self._failing.add(script.lower())
            else:
                self._failing.discard(script.lower())

    def _fail_if_switched_on(self, script: str | None) -> None:
        if script and script.lower() in self._failing:
            raise RuntimeError(f"The probe demo handler is switched to fail for script '{script}'")

    def _add(self, organization_id: str, record: dict[str, Any]) -> None:
        with self._lock:
            self._records.append((organization_id, record))


def probe_demo_routes(oim: Oim, router: APIRouter) -> None:
    """/v1/probe-demo, as the Java backend's ProbeDemoController. Reading needs egradx.probe.view, the switch and sending
    device-info egradx.probe.manage."""
    demo: ProbeDemoResults = oim.probe_demo

    @business
    async def results(request: Request) -> Response:
        caller()
        work_id = query_param(request, "workId", "uuid")
        organization_id = organization_of(caller("egradx.probe.view"))
        return ok(demo.recorded(organization_id, work_id))

    def toggle(fail: bool):  # noqa: ANN202
        @business
        async def switch(request: Request) -> Response:
            caller()
            organization_of(caller("egradx.probe.manage"))
            demo.set_failing(request.path_params["script"], fail)
            return Response(status_code=204)

        switch.__name__ = "fail" if fail else "stop_failing"
        return switch

    @business
    async def collect_device_info(request: Request) -> Response:
        """Sends device-info, one of the scripts OIM ships in backend/src/main/resources/probe-scripts, to one probe, from
        OIM's own code: the work is sent by the application (audited as the system actor ``application``), by the
        script's name, with the defaults its device-info.json gives. The person calling needs egradx.probe.manage to
        reach this endpoint; the send itself checks no permission, only that the probe is in the organization."""
        caller()
        probe_id = query_param(request, "probeId", "uuid")
        if probe_id is None:
            raise invalid_request("Required request parameter 'probeId' for method parameter type UUID is not present")
        organization_id = organization_of(caller("egradx.probe.manage"))
        # docs:region send-work-from-code
        sent = await oim.probes.work.send(organization_id, WorkRequest(
            None, "device-info", probe_id=probe_id, correlation="oim:collect-device-info"))
        # docs:end
        return OimJSONResponse(work_json(sent), status_code=201)

    router.add_api_route("/v1/probe-demo/results", results, methods=["GET"])
    router.add_api_route("/v1/probe-demo/collect-device-info", collect_device_info, methods=["POST"])
    router.add_api_route("/v1/probe-demo/failing/{script}", toggle(True), methods=["PUT"])
    router.add_api_route("/v1/probe-demo/failing/{script}", toggle(False), methods=["DELETE"])
