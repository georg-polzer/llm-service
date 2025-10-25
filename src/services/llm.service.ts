import { OllamaService, OllamaMessage } from './ollama.service.js';
import { MCPClient, MCPToolCall, MCPTool } from '../mcp/mcp-client.js';
import { ConfigManager } from '../mcp/config-manager.js';

export interface ChatRequest {
  message: string;
  conversationHistory?: OllamaMessage[];
  useTools?: boolean;
}

export interface ChatResponse {
  response: string;
  toolsUsed?: Array<{
    tool: string;
    result: any;
  }>;
  conversationHistory: OllamaMessage[];
}

export interface StreamChatRequest extends ChatRequest {
  stream: true;
}

export interface ToolExecutionContext {
  availableTools: Map<string, any>;
  categories: string[];
}

export class LLMService {
  private ollama: OllamaService;
  private mcpClient: MCPClient;
  private configManager: ConfigManager;
  private initialized: boolean = false;

  constructor(configDir?: string) {
    this.configManager = new ConfigManager(configDir);
    
    const config = this.configManager.getServiceConfig();
    this.ollama = new OllamaService(
      config.ollama.baseUrl,
      config.ollama.model,
      config.ollama.options
    );
    
    this.mcpClient = new MCPClient();
  }

  /**
   * Initialize the service
   */
  async initialize(): Promise<void> {
    if (this.initialized) {
      console.log('LLM Service already initialized');
      return;
    }

    try {
      // Validate configuration
      const validation = this.configManager.validate();
      if (!validation.valid) {
        throw new Error(`Configuration validation failed: ${validation.errors.join(', ')}`);
      }

      // Check Ollama health
      const ollamaHealthy = await this.ollama.healthCheck();
      if (!ollamaHealthy) {
        console.warn('Ollama health check failed, attempting to pull model...');
        await this.ollama.pullModel();
      }

      // Connect to MCP servers
      const mcpServers = this.configManager.getEnabledMCPServers();
      for (const server of mcpServers) {
        try {
          await this.mcpClient.connectServer(server);
        } catch (error) {
          console.error(`Failed to connect to MCP server ${server.name}:`, error);
          // Continue with other servers even if one fails
        }
      }

      this.initialized = true;
      console.log('LLM Service initialized successfully');
    } catch (error) {
      console.error('Failed to initialize LLM Service:', error);
      throw error;
    }
  }

  /**
   * Process a chat request
   */
  async chat(request: ChatRequest): Promise<ChatResponse> {
    if (!this.initialized) {
      throw new Error('LLM Service not initialized');
    }

    const {
      message,
      conversationHistory = [],
      useTools = true
    } = request;

    // Build system prompt with discovered capabilities
    let systemPrompt = this.buildSystemPrompt(useTools);
    
    // Create conversation messages
    const messages: OllamaMessage[] = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    
    messages.push(...conversationHistory);
    messages.push({ role: 'user', content: message });

    // Get initial response from LLM
    const response = await this.ollama.generate(messages);
    let responseContent = (response as any).message.content;

    // Check if the response contains tool calls and execute them
    if (useTools) {
      let currentResponse = responseContent;
      let iterationCount = 0;
      const maxIterations = 5; // Prevent infinite loops
      
      while (iterationCount < maxIterations) {
        const toolCallsResult = await this.processToolCalls(currentResponse);
        
        if (!toolCallsResult.hasToolCalls) {
          break; // No more tool calls to process
        }
        
        // If we executed tools, ask the LLM to continue or provide final response
        const toolResultsMessage = iterationCount === 0 
          ? `Previous response: ${currentResponse}\n\nTool execution results:\n${toolCallsResult.results}\n\nPlease continue with any additional tool calls needed, or provide a complete answer to the user's question incorporating these results.`
          : `Additional tool execution results:\n${toolCallsResult.results}\n\nPlease continue with any remaining tool calls needed, or provide a complete final answer.`;
        
        const continueMessages: OllamaMessage[] = [
          ...messages,
          { role: 'assistant', content: currentResponse },
          { role: 'user', content: toolResultsMessage }
        ];
        
        const continueResponse = await this.ollama.generate(continueMessages);
        currentResponse = (continueResponse as any).message.content;
        iterationCount++;
      }
      
      responseContent = currentResponse;
    }

    // Update conversation history
    const updatedHistory = [
      ...conversationHistory,
      { role: 'user' as const, content: message },
      { role: 'assistant' as const, content: responseContent }
    ];

    return {
      response: responseContent,
      conversationHistory: updatedHistory
    };
  }

  /**
   * Process a streaming chat request
   */
  async* chatStream(request: StreamChatRequest): AsyncGenerator<string> {
    if (!this.initialized) {
      throw new Error('LLM Service not initialized');
    }

    const {
      message,
      conversationHistory = [],
      useTools = true
    } = request;

    // Build system prompt with discovered capabilities
    let systemPrompt = this.buildSystemPrompt(useTools);
    
    // Stream response from Ollama - let the LLM handle tool decisions
    const responseGenerator = this.ollama.chatStream(
      message,
      systemPrompt,
      conversationHistory
    );

    for await (const chunk of responseGenerator) {
      yield chunk;
    }
  }

  /**
   * Get available capabilities (dynamically discovered)
   */
  getCapabilities(): any {
    const availableTools = this.mcpClient.getAvailableTools();
    const systemPrompts = this.configManager.getCategories().reduce((acc, cat) => {
      acc[cat] = this.configManager.getSystemPrompt(cat);
      return acc;
    }, {} as Record<string, string>);
    
    // Flatten tools array for better compatibility
    const allTools: any[] = [];
    for (const [serverName, tools] of availableTools) {
      allTools.push(...tools);
    }
    
    return {
      servers: Array.from(availableTools.keys()),
      tools: Object.fromEntries(availableTools), // Original nested format
      allTools, // Flattened array of all tools
      capabilities: allTools, // Alternative property name
      systemPrompts,
      hasCapabilities: allTools.length > 0,
      toolCount: allTools.length
    };
  }

  /**
   * Execute a specific tool
   */
  async executeTool(toolName: string, parameters: Record<string, any>): Promise<any> {
    if (!this.initialized) {
      throw new Error('LLM Service not initialized');
    }

    const result = await this.mcpClient.findAndCallTool(toolName, parameters);
    return result;
  }

  /**
   * Build system prompt with discovered capabilities
   */
  private buildSystemPrompt(useTools: boolean): string {
    let prompt = this.configManager.getSystemPrompt('default');

    if (useTools) {
      // Add dynamically discovered capabilities
      const capabilitiesPrompt = this.mcpClient.getCapabilitiesPrompt();
      if (capabilitiesPrompt) {
        prompt += capabilitiesPrompt;
        
        // Add instructions for tool usage
        prompt += `\n\nTo use these tools, you can make tool calls by including JSON-RPC formatted requests in your response. When making tool calls, use the EXACT parameter names and types from the tool schemas.

IMPORTANT ROUTING WORKFLOW: For routing between place names, you must:
1. First geocode the origin place name to get coordinates [lon, lat]
2. Then geocode the destination place name to get coordinates [lon, lat]  
3. Finally use the route tool with the coordinate arrays (NOT place names)

For example, for routing from place names:

Step 1 - Geocode origin:
\`\`\`json
{
  "jsonrpc": "2.0",
  "id": "geocode-origin",
  "method": "tools/call",
  "params": {
    "name": "geocode",
    "arguments": {
      "query": "Andorra la Vella"
    }
  }
}
\`\`\`

Step 2 - Geocode destination:
\`\`\`json
{
  "jsonrpc": "2.0", 
  "id": "geocode-destination",
  "method": "tools/call",
  "params": {
    "name": "geocode",
    "arguments": {
      "query": "Ordino"
    }
  }
}
\`\`\`

Step 3 - Route with coordinates:
\`\`\`json
{
  "jsonrpc": "2.0",
  "id": "route-call",
  "method": "tools/call", 
  "params": {
    "name": "route",
    "arguments": {
      "origin": [1.5218, 42.5063],
      "destination": [1.5339, 42.5564],
      "mode": "bike"
    }
  }
}
\`\`\`

Always refer to the tool schemas above to use the correct parameter names and types. The tool calls will be executed and you'll receive the results to incorporate in your response.`;
      }
    }

    return prompt;
  }

  /**
   * Process tool calls in LLM response and execute them
   */
  private async processToolCalls(responseContent: string): Promise<{
    hasToolCalls: boolean;
    results: string;
  }> {
    // Look for JSON-RPC tool calls in the response
    const jsonRpcPattern = /```json\s*(\{[\s\S]*?"method":\s*"tools\/call"[\s\S]*?\})\s*```/g;
    const matches = Array.from(responseContent.matchAll(jsonRpcPattern));
    
    if (matches.length === 0) {
      return { hasToolCalls: false, results: '' };
    }

    let results = '';
    for (const match of matches) {
      try {
        const jsonString = match[1];
        if (!jsonString) continue;
        
        const toolCall = JSON.parse(jsonString);
        if (toolCall.method === 'tools/call' && toolCall.params) {
          const { name, arguments: args } = toolCall.params;
          
          console.log(`Executing tool: ${name} with args:`, args);
          const result = await this.mcpClient.findAndCallTool(name, args);
          
          results += `\nTool: ${name}\nResult: ${JSON.stringify(result.data, null, 2)}\n`;
        }
      } catch (error) {
        console.error('Error executing tool call:', error);
        results += `\nTool execution error: ${error instanceof Error ? error.message : String(error)}\n`;
      }
    }

    return {
      hasToolCalls: true,
      results
    };
  }

  /**
   * Shutdown the service
   */
  async shutdown(): Promise<void> {
    await this.mcpClient.disconnectAll();
    this.initialized = false;
    console.log('LLM Service shutdown complete');
  }
}