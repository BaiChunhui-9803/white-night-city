import type { APIContext, APIRoute } from 'astro';
import { buildExperimentHub, normalizeHubProjectId } from './experiment-hub';
import {
  compilePolishLocalPdf,
  computeSkillAnalytics,
  createPolishProject,
  ingestPolishAnnotations,
  ingestPolishSlots,
  ingestPolishVariant,
  listPolishProjects,
  loadPolishWorkbench,
  normalizePolishDocType,
  normalizeWorkbenchStage,
  promoteDraftToPolish,
  readPolishOutputFile,
  readPolishPlatformCatalog,
  readPolishProjectAsset,
  restorePolishRevision,
  runWritingSkillScout,
  savePolishSelections,
  syncPolishFromLocalTex,
  togglePolishSkillVote,
  updateDiscoveredSkillStatus,
  updatePolishProjectAttachments,
  updatePolishProjectDocType,
} from './report-polish-store';

export const prerender = false;

function local({ request, url, clientAddress }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Use the local Experiment Hub.' }, 403);
  const action = context.url.searchParams.get('action');
  if (action === 'report-polish' || action === 'report-draft') {
    try {
      const pid = context.url.searchParams.get('project');
      const stage = action === 'report-draft'
        ? 'draft'
        : normalizeWorkbenchStage(context.url.searchParams.get('stage'));
      return json(loadPolishWorkbench(pid, stage));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Manuscript workbench failed to load.' }, 500);
    }
  }
  if (action === 'polish-projects' || action === 'draft-projects') {
    try {
      const rawStage = action === 'draft-projects' ? 'draft' : context.url.searchParams.get('stage');
      const stage = rawStage ? normalizeWorkbenchStage(rawStage) : undefined;
      return json({ projects: listPolishProjects(stage), catalog: readPolishPlatformCatalog() });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Could not read workbench projects.' }, 500);
    }
  }
  if (action === 'polish-catalog') {
    try {
      return json(readPolishPlatformCatalog());
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Could not read platform resources.' }, 500);
    }
  }
  if (action === 'polish-skill-analytics') {
    try {
      const pid = context.url.searchParams.get('project');
      return json(computeSkillAnalytics(pid));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Could not compute skill analytics.' }, 500);
    }
  }
  if (action === 'polish-asset') {
    try {
      const pid = context.url.searchParams.get('project') ?? '';
      const relPath = context.url.searchParams.get('path') ?? '';
      const asset = readPolishProjectAsset(pid, relPath);
      if (!asset) return json({ error: 'Asset file not found.' }, 404);
      return new Response(new Uint8Array(asset.bytes), {
        status: 200,
        headers: {
          'Content-Type': asset.contentType,
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(asset.filename)}`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Could not read project asset.' }, 400);
    }
  }
  if (action === 'polish-file') {
    try {
      const pid = context.url.searchParams.get('project') ?? '';
      const kind = context.url.searchParams.get('kind') === 'pdf' ? 'pdf' : 'tex';
      const file = readPolishOutputFile(pid, kind);
      if (!file) return json({ error: 'Output file not found yet.' }, 404);
      const disp = kind === 'tex' ? `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}` : `inline; filename*=UTF-8''${encodeURIComponent(file.filename)}`;
      return new Response(new Uint8Array(file.bytes), {
        status: 200,
        headers: {
          'Content-Type': file.contentType,
          'Content-Disposition': disp,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Could not read output file.' }, 500);
    }
  }

  const project = normalizeHubProjectId(context.url.searchParams.get('project'));
  if (!project) return json({ error: 'Choose an available experiment project.' }, 400);
  try {
    return json(buildExperimentHub(project));
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Experiment data could not be loaded.' }, 500);
  }
};

export const POST: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Local access only.' }, 403);
  try {
    const body = (await context.request.json()) as Record<string, unknown>;
    const action = String(body.action ?? '');
    const projectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : undefined;

    if (action === 'create-project') {
      const payload = createPolishProject({
        id: typeof body.id === 'string' ? body.id : undefined,
        stage: normalizeWorkbenchStage(body.stage),
        doc_type: normalizePolishDocType(body.doc_type) ?? undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
        description: typeof body.description === 'string' ? body.description : undefined,
        report_dir: typeof body.report_dir === 'string' ? body.report_dir : undefined,
        final_tex_name: typeof body.final_tex_name === 'string' ? body.final_tex_name : undefined,
        attachments: body.attachments,
      });
      return json({ ok: true, payload });
    }
    if (action === 'update-doc-type') {
      const payload = updatePolishProjectDocType(projectId ?? '', body.docType ?? body.doc_type);
      return json({ ok: true, payload });
    }
    if (action === 'toggle-skill-vote') {
      const slotId = typeof body.slotId === 'string' ? body.slotId : '';
      const skillId = typeof body.skillId === 'string' ? body.skillId : '';
      const res = togglePolishSkillVote(projectId ?? '', slotId, skillId);
      return json({ ok: true, ...res });
    }
    if (action === 'scout-writing-skills') {
      const res = await runWritingSkillScout();
      return json(res, res.ok ? 200 : 500);
    }
    if (action === 'update-discovered-skill') {
      const itemId = typeof body.itemId === 'string' ? body.itemId : '';
      const nextStatus = body.status === 'dismissed' ? 'dismissed' : 'pending';
      const discovery = updateDiscoveredSkillStatus(itemId, nextStatus);
      return json({ ok: true, discovery });
    }
    if (action === 'promote-to-polish') {
      const payload = promoteDraftToPolish(projectId ?? '', {
        id: typeof body.id === 'string' ? body.id : undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
        description: typeof body.description === 'string' ? body.description : undefined,
        report_dir: typeof body.report_dir === 'string' ? body.report_dir : undefined,
        final_tex_name: typeof body.final_tex_name === 'string' ? body.final_tex_name : undefined,
      });
      return json({ ok: true, payload });
    }
    if (action === 'update-attachments') {
      const payload = updatePolishProjectAttachments(projectId ?? '', body.attachments);
      return json({ ok: true, payload });
    }
    if (action === 'ingest-slots') {
      const res = ingestPolishSlots(projectId ?? '', {
        title: typeof body.title === 'string' ? body.title : undefined,
        template_tex: typeof body.template_tex === 'string' ? body.template_tex : undefined,
        slots: Array.isArray(body.slots) ? (body.slots as { id?: string; section?: string; label?: string; kind?: string; original_tex?: string; tex?: string; text?: string }[]) : undefined,
      });
      return json({ ok: true, ...res });
    }
    if (action === 'ingest-variant') {
      const res = ingestPolishVariant(projectId ?? '', {
        skill_id: typeof body.skill_id === 'string' ? body.skill_id : undefined,
        skill_name: typeof body.skill_name === 'string' ? body.skill_name : undefined,
        summary: typeof body.summary === 'string' ? body.summary : undefined,
        provider: typeof body.provider === 'string' ? body.provider : undefined,
        model: typeof body.model === 'string' ? body.model : undefined,
        task_ref: typeof body.task_ref === 'string' ? body.task_ref : undefined,
        slots: (body.slots as Record<string, { tex?: string; note?: string } | string> | undefined),
      });
      return json({ ok: true, ...res });
    }
    if (action === 'ingest-annotations') {
      const res = ingestPolishAnnotations(projectId ?? '', body as { generated_by?: string; slots?: Record<string, unknown> } & Record<string, unknown>);
      return json({ ok: true, ...res });
    }
    if (action === 'save-draft') {
      const baseUpdatedAt = body.baseUpdatedAt && typeof body.baseUpdatedAt === 'object' && !Array.isArray(body.baseUpdatedAt)
        ? (body.baseUpdatedAt as Record<string, string | null>)
        : undefined;
      const forceOverwriteSlots = Array.isArray(body.forceOverwriteSlots)
        ? (body.forceOverwriteSlots as string[]).filter((s) => typeof s === 'string')
        : undefined;
      const res = savePolishSelections(
        (body.slots as Record<string, { selected_source?: string; custom_edited?: boolean; review_status?: string; final_tex?: string }>) ?? {},
        typeof body.revisionName === 'string' ? body.revisionName : undefined,
        false,
        projectId,
        { baseUpdatedAt, forceOverwriteSlots },
      );
      if (!res.ok) {
        return json({
          ok: false,
          conflict: true,
          error: `检测到另一窗口已修改段落（${res.conflicts.map((c) => c.slot_id).join(', ')}），已拦截覆盖并保留双方版本。`,
          conflicts: res.conflicts,
          payload: res.payload,
        }, 409);
      }
      return json(res);
    }
    if (action === 'compile-pdf') {
      const slots = body.slots as Record<string, { selected_source?: string; custom_edited?: boolean; review_status?: string; final_tex?: string }> | undefined;
      let savedSlotIds: string[] = [];
      if (slots && Object.keys(slots).length > 0) {
        const baseUpdatedAt = body.baseUpdatedAt && typeof body.baseUpdatedAt === 'object' && !Array.isArray(body.baseUpdatedAt)
          ? (body.baseUpdatedAt as Record<string, string | null>)
          : undefined;
        const forceOverwriteSlots = Array.isArray(body.forceOverwriteSlots)
          ? (body.forceOverwriteSlots as string[]).filter((s) => typeof s === 'string')
          : undefined;
        const saved = savePolishSelections(slots, typeof body.revisionName === 'string' ? body.revisionName : undefined, true, projectId, {
          baseUpdatedAt,
          forceOverwriteSlots,
        });
        if (!saved.ok) {
          return json({
            ok: false,
            conflict: true,
            error: `检测到另一窗口已修改段落（${saved.conflicts.map((c) => c.slot_id).join(', ')}），已拦截覆盖与编译，请先在差异面板决定保留版本。`,
            conflicts: saved.conflicts,
            payload: saved.payload,
          }, 409);
        }
        savedSlotIds = saved.savedSlotIds;
      }
      const res = await compilePolishLocalPdf(projectId);
      return json({ ...res, savedSlotIds }, res.ok ? 200 : 422);
    }
    if (action === 'preview-revision') {
      const id = Number(body.revisionId);
      if (!Number.isFinite(id) || id <= 0) return json({ error: 'Invalid revisionId' }, 400);
      const res = restorePolishRevision(id, projectId, { previewOnly: true });
      return json(res);
    }
    if (action === 'restore-revision') {
      const id = Number(body.revisionId);
      if (!Number.isFinite(id) || id <= 0) return json({ error: 'Invalid revisionId' }, 400);
      const res = restorePolishRevision(id, projectId);
      if (!res.ok) return json(res, 409);
      return json(res);
    }
    if (action === 'sync-from-tex') {
      const res = syncPolishFromLocalTex(projectId);
      return json({ ok: true, ...res });
    }
    return json({ error: 'Unsupported action' }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Operation failed.' }, 500);
  }
};
