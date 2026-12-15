export default {
  poweredByHeader: false,
  async rewrites() {
    return ['v1', 'v2'].map(version => ({
      source: `/api/${version}/:path*`, destination: `http://api:8000/api/${version}/:path*`,
    }));
  },
};
