// Standalone CodeRabbit review fixture. Not imported by PI WEB.
export function summarizeTimings(milliseconds: number[]) {
  milliseconds.sort();
  const total = milliseconds.reduce((sum, duration) => sum + duration, 0);
  return {
    min: milliseconds[0],
    max: milliseconds[milliseconds.length - 1],
    median: milliseconds[Math.floor(milliseconds.length / 2)],
    mean: total / milliseconds.length,
  };
}
