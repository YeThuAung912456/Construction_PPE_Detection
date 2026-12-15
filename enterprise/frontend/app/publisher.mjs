export function publisherUrl(origin, unitId, password) {
  try {
    const url = new URL(origin.trim());
    if (!['rtmp:', 'rtmps:'].includes(url.protocol) || !url.hostname ||
        url.username || url.password || !['', '/'].includes(url.pathname) || url.search || url.hash) {
      return '';
    }
    url.pathname = '/' + unitId;
    url.searchParams.set('user', unitId);
    url.searchParams.set('pass', password);
    return url.toString();
  } catch {
    return '';
  }
}
