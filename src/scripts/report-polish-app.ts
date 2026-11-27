import type { PolishWorkbenchPayload } from '../studio/report-polish-store';
import { mountReportPolishWorkbench } from '../studio/report-polish-ui';

const mount = document.getElementById('report-polish-root');
const initialScript = document.getElementById('report-polish-initial');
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
    initialPayload: initial,
    initialProjectId: qProject,
  });
}
