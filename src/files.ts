const JS_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/i;
const JS_EXT = /\.[cm]?[jt]sx?$/i;
const PY_TEST = /^(?:test_.*|.*_test)\.py$/;

export function isTestFile(path: string): boolean {
  const norm = path.replace(/\\/g, '/');
  const segments = norm.split('/');
  const base = segments[segments.length - 1];
  if (segments.includes('__snapshots__')) return false;
  if (JS_TEST.test(base)) return true;
  if (PY_TEST.test(base)) return true;
  // Jest treats JS/TS files directly inside __tests__ as tests.
  if (segments.includes('__tests__') && JS_EXT.test(base)) return true;
  return false;
}

export function isTestSupportFile(path: string): boolean {
  if (isTestFile(path)) return true;
  const norm = path.replace(/\\/g, '/');
  const segments = norm.split('/');
  const base = segments[segments.length - 1];
  if (segments.includes('tests') || segments.includes('test') || segments.includes('__tests__')) return true;
  return base === 'conftest.py';
}
