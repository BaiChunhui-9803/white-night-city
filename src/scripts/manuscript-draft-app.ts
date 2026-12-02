import type { PolishWorkbenchPayload } from '../studio/report-polish-store';
import { mountReportPolishWorkbench } from '../studio/report-polish-ui';

const mount = document.getElementById('manuscript-draft-root');
const initialScript = document.getElementById('manuscript-draft-initial');
if (mount) {
  let initial: PolishWorkbenchPayload | undefined;
  if (initialScript?.textContent) {
    try {
      initial = JSON.parse(initialScript.textContent) as PolishWorkbenchPayload;
    } catch {}
  }
  const qProject = new URLSearchParams(location.search).get('project') ?? undefined;
  mountReportPolishWorkbench(mount, {
    embeddedInCity: false,
    stage: 'draft',
    initialPayload: initial,
    initialProjectId: qProject,
  });
}
