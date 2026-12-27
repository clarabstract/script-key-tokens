import type { ScriptKeyRefusal } from './api.ts';

/** Why no key was made or opened, for the command and the library to put in their own form. */
export class Refusal extends Error {
  readonly code: ScriptKeyRefusal;

  constructor(code: ScriptKeyRefusal, message: string) {
    super(message);
    this.code = code;
  }
}

export const notPrivate = (why: string): Refusal =>
  new Refusal(
    'not-private',
    `${why}. A key is only kept where no other account has any right to it. Put the rights right by hand, or, if someone may have read the key, take its public half out of the service's settings and make a new one.`,
  );

export const errorCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | undefined)?.code;

export const isMissing = (error: unknown): boolean =>
  errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR';

export const isDenied = (error: unknown): boolean =>
  ['EACCES', 'EPERM', 'EROFS'].includes(errorCode(error) ?? '');
