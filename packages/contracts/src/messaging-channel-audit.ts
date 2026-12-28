export type MessagingChannelId = 'muse' | 'whatsapp';

export type MessagingChannelErrorCode =
  | 'invalid-input'
  | 'unauthorized-recipient'
  | 'invalid-transition'
  | 'auth-failed'
  | 'connector-error'
  | 'not-found'
  | 'invalid-state';

export class MessagingChannelError extends Error {
  readonly code: MessagingChannelErrorCode;

  constructor(code: MessagingChannelErrorCode, message: string) {
    super(message);
    this.name = 'MessagingChannelError';
    this.code = code;
  }
}

export type MessagingMessageStatus = 'generated' | 'queried' | 'confirmed-received';

export type VerificationSource = 'provider-webhook' | 'device-ack' | 'live-probe' | 'simulated';

export interface AuthorizedChannelRecipient {
  recipientId: string;
  channel: MessagingChannelId;
  identifierSha256: string;
  maskedIdentifier: string;
  label: string;
  createdAt: string;
}

export interface ChannelMessageRecord {
  messageId: string;
  projectId: string;
  channel: MessagingChannelId;
  recipientId: string;
  status: MessagingMessageStatus;
  payloadPreview: string;
  payloadSha256: string;
  remoteStatus?: string;
  providerMessageId?: string;
  verificationSource?: VerificationSource;
  /** Recibo de sonda contra conector real que respalda una confirmación `live-probe`. */
  verificationProbeId?: string;
  receivedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelProbeReceipt {
  probeId: string;
  channel: MessagingChannelId;
  recipientId: string;
  mode: 'loopback-double' | 'live-connector';
  /** Host y puerto contra los que se envió la sonda. Ausente en recibos anteriores. */
  endpointHost?: string;
  authenticated: boolean;
  deliveryConfirmed: boolean;
  providerMessageId?: string;
  httpStatus: number;
  payloadSha256: string;
  detail: string;
  createdAt: string;
}
