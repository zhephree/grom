export async function cmdServe(port) {
  const { createServer } = await import('../server.mjs');
  const server = createServer({ port });
  server.listen(port, '127.0.0.1', () => {
    console.log(`devflow dashboard at http://127.0.0.1:${port}`);
  });
}
