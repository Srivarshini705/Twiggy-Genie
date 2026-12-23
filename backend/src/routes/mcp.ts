import { Router } from 'express';
import { authenticatedUserId, requireAuth } from '../auth/requireAuth.js';
import { createMcpServer } from '../mcp/server.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const router = Router();

router.post('/mcp', requireAuth, async (req, res, next) => {
  const server = createMcpServer(authenticatedUserId(req));
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    next(error);
  }
});

router.get('/mcp', (_req, res) => res.sendStatus(405));
router.delete('/mcp', (_req, res) => res.sendStatus(405));

export default router;
