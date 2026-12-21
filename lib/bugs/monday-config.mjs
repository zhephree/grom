import { STATUSES } from '../issues/status.mjs';

export const DEFAULT_MONDAY_STATUS_LABELS = {
  open: '',
  in_progress: 'Working on it',
  blocked: 'Blocked',
  in_review: 'In review',
  resolved: 'Done',
  dismissed: 'Cancelled',
};

export const MONDAY_API_VERSION = '2026-10';

function cleanString(value, max = 255) {
  if (value == null) return '';
  const s = String(value).trim();
  return s.length > max ? s.slice(0, max) : s;
}

export function normalizeMondayConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const boardId = cleanString(raw.boardId, 64);
  const config = {
    boardId,
    groupId: cleanString(raw.groupId, 128),
    statusColumnId: cleanString(raw.statusColumnId, 128) || 'status',
    priorityColumnId: cleanString(raw.priorityColumnId, 128) || '',
    statusLabels: { ...DEFAULT_MONDAY_STATUS_LABELS },
  };
  if (raw.statusLabels && typeof raw.statusLabels === 'object' && !Array.isArray(raw.statusLabels)) {
    for (const status of STATUSES) {
      if (raw.statusLabels[status] !== undefined && raw.statusLabels[status] !== null) {
        config.statusLabels[status] = cleanString(raw.statusLabels[status], 64);
      }
    }
  }
  return config;
}

export function getMondayConfig(repo, config) {
  const raw = config?.repos?.[repo]?.monday;
  return normalizeMondayConfig(raw);
}

export function validateMondayConfig(value, where, errors) {
  if (value == null) return;
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${where}.monday must be an object like {"boardId":"1234567890"}`);
    return;
  }
  if (value.boardId == null || !String(value.boardId).trim()) {
    errors.push(`${where}.monday.boardId must be a non-empty board id`);
  } else if (typeof value.boardId !== 'string' && typeof value.boardId !== 'number') {
    errors.push(`${where}.monday.boardId must be a string or number`);
  }
  for (const key of ['groupId', 'statusColumnId', 'priorityColumnId']) {
    if (value[key] != null && typeof value[key] !== 'string') {
      errors.push(`${where}.monday.${key} must be a string`);
    }
  }
  if (value.statusLabels != null) {
    if (typeof value.statusLabels !== 'object' || Array.isArray(value.statusLabels)) {
      errors.push(`${where}.monday.statusLabels must be an object mapping grom statuses to Monday status labels`);
    } else {
      for (const [key, label] of Object.entries(value.statusLabels)) {
        if (!STATUSES.includes(key)) {
          errors.push(`${where}.monday.statusLabels.${key} must be one of ${STATUSES.join('|')}`);
        } else if (typeof label !== 'string') {
          errors.push(`${where}.monday.statusLabels.${key} must be a string`);
        }
      }
    }
  }
}
