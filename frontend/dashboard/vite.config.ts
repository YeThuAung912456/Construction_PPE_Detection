import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const { SITEGUARD_DEV_ORIGIN } = loadEnv(mode, '.', 'SITEGUARD_');
  const target = SITEGUARD_DEV_ORIGIN || 'http://127.0.0.1:8080';
  const proxy = { '/api/v1': target, '/live': target };
  return { publicDir: false, server: { proxy }, preview: { proxy } };
});
