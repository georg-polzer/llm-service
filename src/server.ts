import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { LLMService } from './services/llm.service.js';
import { ConfigManager } from './mcp/config-manager.js';
import apiRoutes from './routes/api.routes.js';

async function createServer(): Promise<express.Application> {
  const app = express();
  
  // Load configuration
  const configManager = new ConfigManager();
  const config = configManager.getServiceConfig();

  // Security middleware
  app.use(helmet());

  // CORS configuration
  if (config.server.cors.enabled) {
    app.use(cors({
      origin: config.server.cors.origins,
      credentials: true
    }));
  }

  // Logging middleware
  app.use(morgan('combined'));

  // Body parsing middleware
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Initialize LLM Service
  const llmService = new LLMService();
  await llmService.initialize();
  
  // Make LLM service available to routes
  app.set('llmService', llmService);

  // API routes
  app.use('/api', apiRoutes);

  // Root endpoint
  app.get('/', (req, res) => {
    res.json({
      name: 'LLM Service with MCP Integration',
      version: '1.0.0',
      description: 'A service that wraps Ollama Mistral 7B with MCP capabilities',
      endpoints: {
        chat: 'POST /api/chat',
        streamChat: 'POST /api/chat/stream',
        capabilities: 'GET /api/capabilities',
        tools: 'POST /api/tools/:toolName',
        health: 'GET /api/health'
      }
    });
  });

  // Error handling middleware
  app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error('Unhandled error:', err);
    res.status(500).json({
      error: 'Internal server error',
      details: process.env.NODE_ENV === 'development' ? err.message : undefined
    });
  });

  // 404 handler
  app.use((req: express.Request, res: express.Response) => {
    res.status(404).json({
      error: 'Not found',
      path: req.path
    });
  });

  // Graceful shutdown handler
  process.on('SIGTERM', async () => {
    console.log('SIGTERM received, shutting down gracefully...');
    await llmService.shutdown();
    process.exit(0);
  });

  process.on('SIGINT', async () => {
    console.log('SIGINT received, shutting down gracefully...');
    await llmService.shutdown();
    process.exit(0);
  });

  return app;
}

async function startServer(): Promise<void> {
  try {
    const app = await createServer();
    const configManager = new ConfigManager();
    const config = configManager.getServiceConfig();

    const server = app.listen(config.server.port, config.server.host, () => {
      console.log(`🚀 LLM Service running on http://${config.server.host}:${config.server.port}`);
      console.log(`📊 Health check: http://${config.server.host}:${config.server.port}/api/health`);
      console.log(`🔧 Capabilities: http://${config.server.host}:${config.server.port}/api/capabilities`);
    });

    // Handle server errors
    server.on('error', (error: Error) => {
      console.error('Server error:', error);
      process.exit(1);
    });

  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Start server if this file is run directly
if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}

export { createServer, startServer };