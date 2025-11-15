import express, { Request, Response } from 'express';
import { LLMService } from '../services/llm.service.js';

const router = express.Router();

/**
 * POST /api/chat
 * Process a chat request
 */
router.post('/chat', async (req: Request, res: Response): Promise<void> => {
  try {
    const llmService = req.app.get('llmService') as LLMService;
    
    const {
      message,
      conversationHistory,
      useTools = true
    } = req.body;

    // Log the incoming request details
    console.log('=== Incoming Chat Request ===');
    console.log('Message:', message);
    console.log('Conversation History:', conversationHistory ? `${conversationHistory.length} messages` : 'none');
    console.log('Use Tools:', useTools);
    console.log('Full Request Body:', JSON.stringify(req.body, null, 2));
    console.log('==============================');

    if (!message || typeof message !== 'string') {
      res.status(400).json({
        error: 'Message is required and must be a string'
      });
      return;
    }

    const response = await llmService.chat({
      message,
      conversationHistory,
      useTools
    });

    // Log if GeoJSON data is being returned
    if (response.geoJson && response.geoJson.length > 0) {
      console.log('=== Returning Response with GeoJSON ===');
      console.log('GeoJSON objects count:', response.geoJson.length);
      response.geoJson.forEach((item, index) => {
        console.log(`GeoJSON ${index + 1} from ${item.tool}:`, typeof item.geoJson);
      });
      console.log('=====================================');
    }

    res.json(response);
  } catch (error) {
    console.error('Chat error:', error);
    res.status(500).json({
      error: 'Failed to process chat request',
      details: error instanceof Error ? error.message : String(error)
    });
  }
});

/**
 * POST /api/chat/stream
 * Process a streaming chat request
 */
router.post('/chat/stream', async (req: Request, res: Response): Promise<void> => {
  try {
    const llmService = req.app.get('llmService') as LLMService;
    
    const {
      message,
      conversationHistory,
      useTools = false
    } = req.body;

    if (!message || typeof message !== 'string') {
      res.status(400).json({
        error: 'Message is required and must be a string'
      });
      return;
    }

    // Set up Server-Sent Events
    res.writeHead(200, {
      'Content-Type': 'text/plain',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Cache-Control'
    });

    try {
      const responseGenerator = llmService.chatStream({
        message,
        conversationHistory,
        useTools,
        stream: true
      });

      for await (const chunk of responseGenerator) {
        res.write(`data: ${JSON.stringify({ content: chunk })}\n\n`);
      }

      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    } catch (streamError) {
      res.write(`data: ${JSON.stringify({ error: streamError instanceof Error ? streamError.message : String(streamError) })}\n\n`);
    }

    res.end();
  } catch (error) {
    console.error('Streaming chat error:', error);
    res.status(500).json({
      error: 'Failed to process streaming chat request',
      details: error instanceof Error ? error.message : String(error)
    });
  }
});

/**
 * GET /api/capabilities
 * Get available capabilities and tools
 */
router.get('/capabilities', async (req: Request, res: Response): Promise<void> => {
  try {
    const llmService = req.app.get('llmService') as LLMService;
    const capabilities = llmService.getCapabilities();
    
    res.json(capabilities);
  } catch (error) {
    console.error('Capabilities error:', error);
    res.status(500).json({
      error: 'Failed to get capabilities',
      details: error instanceof Error ? error.message : String(error)
    });
  }
});

/**
 * POST /api/tools/:toolName
 * Execute a specific tool
 */
router.post('/tools/:toolName', async (req: Request, res: Response): Promise<void> => {
  try {
    const llmService = req.app.get('llmService') as LLMService;
    const { toolName } = req.params;
    const { parameters = {} } = req.body;

    if (!toolName) {
      res.status(400).json({
        error: 'Tool name is required'
      });
      return;
    }

    const result = await llmService.executeTool(toolName, parameters);
    
    res.json(result);
  } catch (error) {
    console.error(`Tool execution error for ${req.params.toolName}:`, error);
    res.status(500).json({
      error: `Failed to execute tool ${req.params.toolName}`,
      details: error instanceof Error ? error.message : String(error)
    });
  }
});

/**
 * GET /api/health
 * Health check endpoint
 */
router.get('/health', async (req: Request, res: Response): Promise<void> => {
  try {
    const llmService = req.app.get('llmService') as LLMService;
    
    // Simple health check - just verify service is initialized
    // Don't call getCapabilities() as it includes system prompts that might trigger tool execution
    const isHealthy = llmService && typeof llmService.getCapabilities === 'function';
    
    res.json({
      status: isHealthy ? 'healthy' : 'unhealthy',
      timestamp: new Date().toISOString(),
      service: 'llm-service'
    });
  } catch (error) {
    console.error('Health check error:', error);
    res.status(503).json({
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

export default router;