// The types of the approved contract, spec/api.d.ts, which says what
// each one promises.

export type ScriptKeyName = string;

export interface ScriptPublicKey {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
}

export interface MadeScriptKey {
  readonly name: ScriptKeyName;
  readonly publicKey: ScriptPublicKey;
}

export type ScriptKeyRefusal =
  | 'key-exists'
  | 'no-key'
  | 'no-home'
  | 'not-private'
  | 'synced-or-roaming'
  | 'damaged';

export interface MakeScriptKeyCommand {
  readonly command: 'make-script-key';
  readonly arguments: {
    readonly name: ScriptKeyName;
    readonly '--replace'?: true;
  };
  readonly stdout: MadeScriptKey;
  readonly stderr: string;
  readonly exitCode: 0 | 1 | 2 | 3;
}

export interface ScriptTokenOptions {
  /** The token's `iss`, exactly as the service's settings have it. */
  readonly issuer: string;
  /** The token's `aud`: the one service it is for. */
  readonly audience: string;
  /** Whole seconds from 1 to 300. Default: 60. */
  readonly lifetimeSeconds?: number;
}

export interface ScriptKey {
  readonly name: ScriptKeyName;
  /** The public half of the key this signs with. No secret. */
  readonly publicKey: ScriptPublicKey;
  /**
   * Signs a new token for one service. Call it for each request. The
   * token is a credential until it expires, so don't log it.
   */
  signToken(options: ScriptTokenOptions): Promise<string>;
}

export class ScriptKeyError extends Error {
  override readonly name = 'ScriptKeyError';
  readonly code: Exclude<ScriptKeyRefusal, 'key-exists' | 'no-home'>;

  constructor(code: ScriptKeyError['code'], message: string) {
    super(message);
    this.code = code;
  }
}
