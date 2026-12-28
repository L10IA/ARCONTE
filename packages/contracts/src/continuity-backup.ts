export interface BackupFileEntry {
  relativePath: string;
  sha256: string;
  sizeBytes: number;
}

export interface BackupManifest {
  backupId: string;
  schemaVersion: 1 | 2;
  appVersion: string;
  createdAt: string;
  label: string;
  files: BackupFileEntry[];
  declaredMissing?: string[];
  manifestSha256: string;
}

export interface BackupVerificationResult {
  backupId: string;
  status: 'verified' | 'verified-with-omissions' | 'incomplete-legacy' | 'corrupt';
  valid: boolean;
  checkedFiles: number;
  tamperedFiles: string[];
  missingFiles: string[];
  detail: string;
}

export interface BackupRestoreResult {
  backupId: string;
  mode: 'complete' | 'partial';
  missingFiles: string[];
  restoredAt: string;
  restoredFiles: number;
  interruptedRunsReconciled: number;
  preRestoreBackupId: string;
  reserveKind: 'verified' | 'raw';
  reservePath: string;
  preservedHarness: boolean;
  detail: string;
}

export interface ContinuitySnapshot {
  backupsRoot: string;
  backups: BackupManifest[];
}

export interface ContinuityBackupApi {
  getSnapshot(): Promise<ContinuitySnapshot>;
  createBackup(input?: { label?: string }): Promise<{ snapshot: ContinuitySnapshot; manifest: BackupManifest }>;
  verifyBackup(backupId: string): Promise<BackupVerificationResult>;
  restoreBackup(backupId: string): Promise<{ snapshot: ContinuitySnapshot; result: BackupRestoreResult }>;
}

export interface DesktopRestoreReceipt {
  requestId: string;
  backupId: string;
  status: 'restored' | 'failed';
  detail: string;
  result?: BackupRestoreResult;
}

export interface DesktopContinuityApi extends Omit<ContinuityBackupApi, 'getSnapshot' | 'restoreBackup'> {
  getSnapshot(): Promise<ContinuitySnapshot & { lastRestore: DesktopRestoreReceipt | null }>;
  restoreBackup(backupId: string): Promise<{ backupId: string; status: 'scheduled' }>;
}
