/** Renders the string messages from a TanStack Form field's error list. */
export function fieldErrorMessages(errors: ReadonlyArray<unknown>): string[] {
  return errors.filter((e): e is string => typeof e === 'string' && e.length > 0)
}
