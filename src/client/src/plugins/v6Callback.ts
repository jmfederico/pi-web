/**
 * The registry validates contributed callbacks as opaque functions and stores them under v5-shaped internal types.
 * v6 inputs are separate, so its adapters restate the callback's real signature here, in one place.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- The caller names the v6 signature.
export function v6Callback<Callback extends (...args: never[]) => unknown>(callback: (...args: never[]) => unknown): Callback {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- See above; TypeScript cannot relate the two contracts.
  return callback as unknown as Callback;
}
