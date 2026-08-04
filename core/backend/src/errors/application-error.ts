export interface ApplicationErrorOptions {
  detail: string;
  statusCode: number;
  cause?: unknown;
}

export class ApplicationError extends Error {
  readonly statusCode: number;

  constructor(options: ApplicationErrorOptions) {
    super(
      options.detail,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "ApplicationError";
    this.statusCode = options.statusCode;
  }
}
