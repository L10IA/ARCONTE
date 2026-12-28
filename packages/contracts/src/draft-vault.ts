export type DraftEntry = [key: string, value: string];
/** `null` retira la entrada. */
export type DraftChange = [key: string, value: string | null];

/** Longitudes en caracteres. `total` suma claves y valores. */
export const draftVaultLimits = { key: 2048, value: 256 * 1024, entries: 512, total: 4 * 1024 * 1024 } as const;

export interface DraftReceipt {
  /** Falso cuando lo escrito solo está en memoria y se perdería al cerrar. */
  kept: boolean;
}
export interface DraftSnapshot extends DraftReceipt {
  entries: DraftEntry[];
}
export interface DraftVaultApi {
  load(): Promise<DraftSnapshot>;
  save(changes: DraftChange[]): Promise<DraftReceipt>;
}
