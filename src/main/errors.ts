import { Schema } from 'effect'

export class MissingApiKey extends Schema.TaggedError<MissingApiKey>()('MissingApiKey', { message: Schema.String }) {}

export class ConfigError extends Schema.TaggedError<ConfigError>()('ConfigError', { message: Schema.String, cause: Schema.Defect() }) {}

export const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : JSON.stringify(cause)
