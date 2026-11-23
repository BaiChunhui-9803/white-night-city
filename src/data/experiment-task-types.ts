import {
  experimentAlgorithms, experimentMaps, experimentModes, generalTaskType, smacTaskType,
  type ExperimentIdentity, type ExperimentServer, type ExperimentSubmission,
  type ExperimentTaskField, type ExperimentTaskType, type LegacySmacSubmission, type TaskParameter,
} from './experiment-console.ts';

export const builtInTaskTypes: ExperimentTaskType[] = [
  { id: generalTaskType, label: 'General task', fields: [] },
  { id: smacTaskType, label: 'SMAC training and qualification', fields: [] },
];

const idPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
const keyPattern = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const kinds = ['text', 'integer', 'number', 'boolean', 'choice'] as const;
const object = (input: unknown): Record<string, unknown> | null =>
  input !== null && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
const validNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function advertisedTaskTypes(input: unknown): ExperimentTaskType[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((item): ExperimentTaskType[] => {
    const type = object(item);
    if (!type || typeof type.id !== 'string' || !idPattern.test(type.id) || type.id === smacTaskType
      || typeof type.label !== 'string' || !type.label.trim() || type.label.length > 80
      || !Array.isArray(type.fields) || type.fields.length > 12 || (type.id === generalTaskType && type.fields.length)) return [];
    const fields: ExperimentTaskField[] = [];
    for (const entry of type.fields) {
      const field = object(entry);
      if (!field || typeof field.key !== 'string' || !keyPattern.test(field.key) || fields.some(({ key }) => key === field.key)
        || typeof field.label !== 'string' || !field.label.trim() || field.label.length > 80
        || !kinds.includes(field.type as ExperimentTaskField['type'])) return [];
      const kind = field.type as ExperimentTaskField['type'];
      const choices = Array.isArray(field.choices) ? field.choices : undefined;
      if (kind === 'choice' && (!choices?.length || choices.length > 24
        || choices.some((value) => typeof value !== 'string' || !value || value.length > 100)
        || new Set(choices).size !== choices.length)) return [];
      if ((field.min !== undefined && !validNumber(field.min)) || (field.max !== undefined && !validNumber(field.max))
        || (validNumber(field.min) && validNumber(field.max) && field.max < field.min)) return [];
      fields.push({
        key: field.key, label: field.label, type: kind, required: field.required === true,
        min: validNumber(field.min) ? field.min : undefined, max: validNumber(field.max) ? field.max : undefined,
        choices: kind === 'choice' ? choices as string[] : undefined,
      });
    }
    return [{ id: type.id, label: type.label, fields }];
  });
}

export function experimentTaskTypes(servers: readonly ExperimentServer[]) {
  const types = new Map(builtInTaskTypes.map((type) => [type.id, type]));
  for (const server of servers) {
    for (const type of advertisedTaskTypes(server.snapshot?.admission?.taskTypes)) {
      if (!types.has(type.id)) types.set(type.id, type);
    }
  }
  return [...types.values()];
}

export function taskParameters(type: ExperimentTaskType, input: unknown): Record<string, TaskParameter> {
  const value = object(input);
  if (!value || Object.keys(value).some((key) => !type.fields.some((field) => field.key === key))) {
    throw new Error('Use the parameters registered for this task type.');
  }
  const fields: [string, TaskParameter][] = [];
  for (const field of type.fields) {
    const item = Object.hasOwn(value, field.key) ? value[field.key] : undefined;
    if (item === undefined || item === '') {
      if (field.required) throw new Error('Enter ' + field.label + '.');
      continue;
    }
    const accepted = field.type === 'text' ? typeof item === 'string' && item.length <= 500
      : field.type === 'boolean' ? typeof item === 'boolean'
      : field.type === 'choice' ? typeof item === 'string' && field.choices?.includes(item)
      : validNumber(item) && (field.type !== 'integer' || Number.isSafeInteger(item))
        && (field.min === undefined || item >= field.min) && (field.max === undefined || item <= field.max);
    if (!accepted) throw new Error('Check the value for ' + field.label + '.');
    fields.push([field.key, item as TaskParameter]);
  }
  return Object.fromEntries(fields);
}

function smacFields(input: Record<string, unknown>, label: string) {
  const { map, algorithm, mode, seeds, steps, allow_mmm2_training } = input;
  if (!experimentMaps.includes(map as LegacySmacSubmission['map']) || !experimentAlgorithms.includes(algorithm as LegacySmacSubmission['algorithm'])
    || typeof mode !== 'string' || !Object.hasOwn(experimentModes, mode)) throw new Error('Choose a registered SMAC map, algorithm and run mode.');
  if (!Array.isArray(seeds) || !seeds.length || seeds.some((seed) => ![1, 2, 3].includes(seed)) || new Set(seeds).size !== seeds.length) {
    throw new Error('Choose one or more distinct seeds from 1, 2 and 3.');
  }
  if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 9600 || steps > 20_000_000 || steps % 3200) {
    throw new Error('Steps per seed must be between 9,600 and 20,000,000 in multiples of 3,200.');
  }
  if (map === 'MMM2' && mode !== 'qualify_only' && allow_mmm2_training !== true) {
    throw new Error('MMM2 training requires an explicit additional training budget.');
  }
  return { map: map as LegacySmacSubmission['map'], algorithm: algorithm as LegacySmacSubmission['algorithm'],
    mode: mode as LegacySmacSubmission['mode'], seeds: [...seeds].sort((a, b) => a - b), steps, label, allow_mmm2_training: allow_mmm2_training === true };
}

export function parseExperimentTask(input: Record<string, unknown>, types: ExperimentTaskType[]): ExperimentSubmission {
  if (typeof input.id !== 'string' || !/^wnc_[a-f0-9]{32}$/.test(input.id)) throw new Error('Use a valid task ID.');
  if (input.taskType === undefined && ('map' in input || 'algorithm' in input || 'label' in input)) {
    if (typeof input.label !== 'string' || input.label.length > 100) throw new Error('Use a label of at most 100 characters.');
    return { id: input.id, title: input.label.trim() || input.id, taskType: smacTaskType, notes: '', parameters: smacFields(input, input.label) };
  }
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 100) throw new Error('Enter a task name of at most 100 characters.');
  const notes = input.notes ?? '';
  if (typeof notes !== 'string' || notes.length > 1000) throw new Error('Use at most 1,000 characters for task notes.');
  const type = types.find(({ id }) => id === (input.taskType ?? generalTaskType));
  if (!type) throw new Error('Choose a registered task type.');
  const title = input.title.trim();
  const parameters = type.id === smacTaskType ? smacFields(object(input.parameters) ?? {}, title) : taskParameters(type, input.parameters ?? {});
  return { id: input.id, title, taskType: type.id, notes: notes.trim(), parameters };
}

export function readStoredExperimentTask(raw: ExperimentSubmission | LegacySmacSubmission): ExperimentSubmission {
  if ('taskType' in raw) return raw;
  const { id, label } = raw;
  return { id, title: label.trim() || id, taskType: smacTaskType, notes: '', parameters: smacFields({ ...raw }, label) };
}

export function legacySmacSubmission(spec: ExperimentSubmission): LegacySmacSubmission | null {
  if (spec.taskType !== smacTaskType) return null;
  return { id: spec.id, ...smacFields(spec.parameters, typeof spec.parameters.label === 'string' ? spec.parameters.label : spec.title) };
}

export function jobTitle(job: ExperimentIdentity) { return job.title?.trim() || job.label?.trim() || job.id; }

export function jobTaskType(job: ExperimentIdentity) {
  return job.taskType || (job.map || job.algorithm ? smacTaskType : generalTaskType);
}

export function supportsTaskType(server: ExperimentServer, taskType: string) {
  if (server.monitorOnly) return false;
  if (server.type === 'legacy') return taskType === smacTaskType;
  const admission = server.snapshot?.admission;
  if (taskType === smacTaskType) return !!(admission?.recipes?.length || admission?.algorithms?.length);
  return advertisedTaskTypes(admission?.taskTypes).some(({ id }) => id === taskType);
}
