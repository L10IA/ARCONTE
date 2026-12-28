export type EventFeedSeverity = 'info' | 'warning' | 'error';

export class EventFeedError extends Error {
  readonly code: 'invalid-input' | 'unauthorized' | 'forbidden-scope' | 'invalid-cursor' | 'not-found';

  constructor(code: EventFeedError['code'], message: string) {
    super(message);
    this.name = 'EventFeedError';
    this.code = code;
  }
}

export interface EventFeedEntry {
  seq: number;
  eventId: string;
  topic: string;
  projectId: string | null;
  severity: EventFeedSeverity;
  summary: string;
  payload: Record<string, unknown>;
  checksumSha256: string;
  createdAt: string;
}

export interface EventFeedTokenRecord {
  tokenId: string;
  label: string;
  tokenHashSha256: string;
  allowedTopics: string[];
  allowedProjects: string[];
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface IssueEventFeedTokenInput {
  label: string;
  allowedTopics: string[];
  allowedProjects: string[];
  expiresAt?: string | null;
}

export interface IssuedEventFeedToken {
  tokenId: string;
  token: string;
  record: EventFeedTokenRecord;
}

export interface PublishEventFeedInput {
  topic: string;
  projectId?: string | null;
  severity: EventFeedSeverity;
  summary: string;
  payload?: Record<string, unknown>;
}

export interface EventFeedCursorQuery {
  token: string;
  cursor: number;
  limit?: number;
  topic?: string;
  projectId?: string;
}

export interface EventFeedQueryResult {
  events: EventFeedEntry[];
  nextCursor: number;
  hasMore: boolean;
}
