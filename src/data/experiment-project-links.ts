import { experimentPanels, externalExperimentSites } from './experiment-panels.ts';
import { panelScene, sceneHash } from './interiors.ts';
import type { ExperimentProject } from './experiment-console.ts';

export function experimentProjectPanels(repository: string) {
  const key = repository.toLowerCase();
  const internal = experimentPanels.filter((panel) => panel.repository.toLowerCase() === key)
    .map(({ id, title }) => ({ id, title }));
  const external = externalExperimentSites.find((site) => site.repository.toLowerCase() === key);
  return external ? [...internal, { id: 'project-site', title: external.title }] : internal;
}

export function experimentProjectHref(project: ExperimentProject, panel = false) {
  const query = new URLSearchParams({ repository: project.repository });
  if (panel && project.panel) query.set('experiment', project.panel);
  return '/?' + query + sceneHash(panelScene);
}
