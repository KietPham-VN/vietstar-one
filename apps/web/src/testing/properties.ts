// Property tests (fast-check): a rule stated for every input instead of for chosen examples.
import * as fc from 'fast-check'

/**
 * Checks `property` for 500 generated inputs. The seed is fixed, so a pull request fails for its own change and never
 * for an input drawn that day; to search further, change the seed or the number of runs locally. fast-check shrinks a
 * failure to the smallest input and prints it: keep that input as an example test beside the fix.
 */
export async function holds<T>(property: fc.Property<T>): Promise<void> {
  await fc.assert(property, { seed: 159, numRuns: 500 })
}
