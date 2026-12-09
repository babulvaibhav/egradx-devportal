package com.egradx.oim.probe;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.egradx.oim.common.tenant.CurrentTenant;
import com.egradx.probe.EgradxProbeWork;

/**
 * What OIM's showcase probe result handler ({@link ProbeDemoResults}) received, and its failing switch. The same
 * endpoints in the Node and Python backends. Reading needs {@code egradx.probe.view}, the switch
 * {@code egradx.probe.manage}: the permissions of the probe admin API itself.
 */
@RestController
@RequestMapping("/v1/probe-demo")
public class ProbeDemoController {

	private final ProbeDemoResults results;
	private final CurrentTenant currentTenant;
	private final EgradxProbeWork work;

	public ProbeDemoController(ProbeDemoResults results, CurrentTenant currentTenant, EgradxProbeWork work) {
		this.results = results;
		this.currentTenant = currentTenant;
		this.work = work;
	}

	/**
	 * Sends {@code device-info}, one of the scripts OIM ships in src/main/resources/probe-scripts, to one probe, from
	 * OIM's own code: the work is sent by the application (audited as the system actor {@code application}), by the
	 * script's name, with the defaults its device-info.json gives. The person calling needs {@code egradx.probe.manage}
	 * to reach this endpoint; the send itself checks no permission, only that the probe is in the organization.
	 */
	@PostMapping("/collect-device-info")
	@PreAuthorize("hasAuthority('egradx.probe.manage')")
	public ResponseEntity<EgradxProbeWork.WorkView> collectDeviceInfo(@RequestParam UUID probeId) {
		UUID organizationId = currentTenant.organizationId();
		// docs:region send-work-from-code
		EgradxProbeWork.WorkView sent = work.send(organizationId, new EgradxProbeWork.WorkRequest(
				null, probeId, null, "device-info", null, null, null, null, null, "oim:collect-device-info"));
		// docs:end
		return ResponseEntity.status(201).body(sent);
	}

	/** What the handler was handed for the caller's organization, oldest first; one work's with {@code workId}. */
	@GetMapping("/results")
	@PreAuthorize("hasAuthority('egradx.probe.view')")
	public List<Map<String, Object>> results(@RequestParam(required = false) UUID workId) {
		return results.recorded(currentTenant.organizationId(), workId);
	}

	/** From now on the handler throws for this script's results, so they are retried, then parked. */
	@PutMapping("/failing/{script}")
	@PreAuthorize("hasAuthority('egradx.probe.manage')")
	public ResponseEntity<Void> fail(@PathVariable String script) {
		currentTenant.organizationId();
		results.setFailing(script, true);
		return ResponseEntity.noContent().build();
	}

	/** The handler takes this script's results again. */
	@DeleteMapping("/failing/{script}")
	@PreAuthorize("hasAuthority('egradx.probe.manage')")
	public ResponseEntity<Void> stopFailing(@PathVariable String script) {
		currentTenant.organizationId();
		results.setFailing(script, false);
		return ResponseEntity.noContent().build();
	}
}
