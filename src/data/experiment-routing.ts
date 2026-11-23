import { smacTaskType, type ExperimentRequest, type ExperimentServer } from './experiment-console.ts';
import { advertisedTaskTypes, legacySmacSubmission, supportsTaskType, taskParameters } from './experiment-task-types.ts';

export function experimentServerCapacity(server: ExperimentServer) {
  const snapshot = server.snapshot;
  if (server.monitorOnly || snapshot?.connection !== 'online' || snapshot.scheduler.managed || snapshot.scheduler.paused) return 0;
  if (server.type === 'legacy') {
    const { availableGpus, cpu, memory, disk } = snapshot.resources;
    if (!snapshot.scheduler.verified || ![cpu.tone, memory.tone, disk.tone].every((tone) => tone === 'green' || tone === 'yellow')) return 0;
    const committed = snapshot.jobs.filter(({ status }) => status === 'QUEUED' || status === 'RUNNING' || status === 'STARTING').length;
    return Math.max(0, Math.min(availableGpus ?? 0, (snapshot.scheduler.workers ?? 1) - committed));
  }
  const admission = snapshot.admission;
  return admission?.device === server.device && admission.available ? Math.max(0, admission.freeSlots ?? 1) : 0;
}

export function chooseExperimentServer(request: ExperimentRequest, servers: readonly ExperimentServer[], excluded: ReadonlySet<string>) {
  const ids = request.target ? [request.target] : request.preference;
  for (const id of ids) {
    if (excluded.has(id)) continue;
    const server = servers.find((item) => item.id === id);
    if (!server || experimentServerCapacity(server) < 1 || !supportsTaskType(server, request.spec.taskType)) continue;
    if (server.type === 'legacy') return server;
    const admission = server.snapshot!.admission!;
    if (request.spec.taskType !== smacTaskType) {
      const type = advertisedTaskTypes(admission.taskTypes).find(({ id }) => id === request.spec.taskType)!;
      try { taskParameters(type, request.spec.parameters); return server; }
      catch { continue; }
    }
    const { map, algorithm, mode } = legacySmacSubmission(request.spec)!;
    const compatible = admission.recipes
      ? admission.recipes.some((recipe) => recipe.algorithm === algorithm && recipe.maps.includes(map) && recipe.modes.includes(mode))
      : admission.algorithms?.includes(algorithm) && admission.modes?.includes(mode);
    if (compatible) return server;
  }
  return null;
}
