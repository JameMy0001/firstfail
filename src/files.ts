export function isTestFile(path: string): boolean {
  const norm = path.replace(/\\/g, '/');
  const segments = norm.split('/');
  const base = segments[segments.length - 1];
  if (segments.includes('tests') || segments.includes('__tests__')) return true;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/i.test(base)) return true;
  if (/^test_.*\.py$/.test(base)) return true;
  if (/^.*_test\.py$/.test(base)) return true;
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
