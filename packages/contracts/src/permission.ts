export interface PermissionGrantRef {
  schemaVersion: 1;
  id: string;
  projectId: string;
}

export interface ApprovalResponse {
  schemaVersion: 1;
  requestId: string;
  decision: 'allow-once' | 'allow-session' | 'deny';
}
