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
  geoJson?: Array<{
    tool: string;
    geoJson: any;
  }>;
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
      useTools = false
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

    console.log('=== Calling Ollama LLM ===');
    console.log('System Prompt Length:', systemPrompt?.length || 0);
    console.log('Messages to LLM:', JSON.stringify(messages.map(m => ({ role: m.role, contentLength: m.content.length })), null, 2));
    console.log('Full User Message:', message);
    console.log('========================');

    // Get initial response from LLM
    const response = await this.ollama.generate(messages);
    let responseContent = (response as any).message.content;

    console.log('=== LLM Response ===');
    console.log('Response Length:', responseContent.length);
    console.log('Response Content:', responseContent);
    console.log('==================');

    // Check if the response contains tool calls and execute them
    let allToolResults: Array<{ tool: string; result: any }> = [];
    let allGeoJsonObjects: Array<{ tool: string; geoJson: any }> = [];
    
    if (useTools) {
      let currentResponse = responseContent;
      let iterationCount = 0;
      const maxIterations = 5; // Prevent infinite loops
      
      while (iterationCount < maxIterations) {
        console.log(`=== Tool Processing Iteration ${iterationCount + 1} ===`);
        const toolCallsResult = await this.processToolCalls(currentResponse);
        
        if (!toolCallsResult.hasToolCalls) {
          console.log('No tool calls found in response');
          break; // No more tool calls to process
        }
        
        // Accumulate tool results and GeoJSON objects
        allToolResults.push(...toolCallsResult.toolResults);
        allGeoJsonObjects.push(...toolCallsResult.geoJsonObjects);
        
        console.log('Tool execution results:', toolCallsResult.results);
        
        // If we executed tools, ask the LLM to continue or provide final response
        const toolResultsMessage = iterationCount === 0 
          ? `Previous response: ${currentResponse}\n\nTool execution results:\n${toolCallsResult.results}\n\nIf the tool provided the answer to the user question, provide the answer to the user's question incorporating these results in human-readable language. Don't include any JSON data from the tool response other than the result itself. If the tool only gave an intermediate result, please continue with any additional tool calls needed.`
          : `Additional tool execution results:\n${toolCallsResult.results}\n\nPlease continue with any remaining tool calls needed, or provide a complete final answer.`;
        
        console.log('=== Sending Tool Results Back to LLM ===');
        console.log('Tool Results Message:', toolResultsMessage);
        console.log('=========================================');
        
        const continueMessages: OllamaMessage[] = [
          ...messages,
          { role: 'assistant', content: currentResponse },
          { role: 'user', content: toolResultsMessage }
        ];
        
        const continueResponse = await this.ollama.generate(continueMessages);
        currentResponse = (continueResponse as any).message.content;
        
        console.log(`=== LLM Response ${iterationCount + 1} ===`);
        console.log('Continue Response:', currentResponse);
        console.log('================================');
        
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

    const result: ChatResponse = {
      response: responseContent,
      conversationHistory: updatedHistory
    };

    // Add tool results if any were executed
    if (allToolResults.length > 0) {
      result.toolsUsed = allToolResults;
    }

    // Add GeoJSON objects if any were found
    if (allGeoJsonObjects.length > 0) {
      result.geoJson = allGeoJsonObjects;
      console.log('=== Returning GeoJSON Objects ===');
      console.log('Total GeoJSON objects:', allGeoJsonObjects.length);
      allGeoJsonObjects.forEach((item, index) => {
        console.log(`GeoJSON ${index + 1} from tool ${item.tool}:`, JSON.stringify(item.geoJson, null, 2));
      });
      console.log('================================');
    }

    return result;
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

CRITICAL: DO NOT USE TOOLS for these types of requests:
- System health checks
- General questions about status 
- Conversational responses
- Questions about what you can do
- Simple greetings or acknowledgments

TOOL USAGE RULES:
1. For GEOCODING requests (finding coordinates of a place):
   - Use ONLY the geocode tool
   - Do NOT use routing tools
   - Provide a direct, concise answer with just the coordinates
   - Do NOT mention other tools or capabilities

2. For ROUTING requests (planning a route between two places):
   - First geocode origin and destination separately
   - Then use route tool with the coordinate results

3. For POI or COVERAGE requests:
   - Use the appropriate tool (poi_coverage, isochrones)

RESPONSE STYLE:
- Be direct and concise
- Only answer what was asked
- Do NOT suggest other tools or actions
- Do NOT mention capabilities or user requirements
- Just provide the requested information

Example for GEOCODING only:
\`\`\`json
{
  "jsonrpc": "2.0",
  "id": "geocode-query",
  "method": "tools/call",
  "params": {
    "name": "geocode",
    "arguments": {
      "query": "Avinguda Meritxell, Andorra la Vella"
    }
  }
}
\`\`\`

NEVER use placeholder values like '<insert address>' or '<insert coordinates>'. Always use real values from the user's request or previous tool results.`;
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
    toolResults: Array<{ tool: string; result: any }>;
    geoJsonObjects: Array<{ tool: string; geoJson: any }>;
  }> {
    console.log('=== Processing Tool Calls ===');
    console.log('Response to scan for tools:', responseContent);
    
    // Look for JSON-RPC tool calls in the response
    const jsonRpcPattern = /```json\s*(\{[\s\S]*?"method":\s*"tools\/call"[\s\S]*?\})\s*```/g;
    const matches = Array.from(responseContent.matchAll(jsonRpcPattern));
    
    console.log(`Found ${matches.length} potential tool calls`);
    
    if (matches.length === 0) {
      console.log('No tool calls detected');
      return { 
        hasToolCalls: false, 
        results: '', 
        toolResults: [], 
        geoJsonObjects: [] 
      };
    }

    let results = '';
    const toolResults: Array<{ tool: string; result: any }> = [];
    const geoJsonObjects: Array<{ tool: string; geoJson: any }> = [];
    for (let i = 0; i < matches.length; i++) {
      const match = matches[i];
      if (!match) continue;
      
      console.log(`=== Processing Tool Call ${i + 1}/${matches.length} ===`);
      
      try {
        const jsonString = match[1];
        if (!jsonString) {
          console.log('Empty JSON string, skipping');
          continue;
        }
        
        console.log('Raw JSON extracted:', jsonString);
        
        // Clean up the JSON string to handle common formatting issues
        const cleanedJson = jsonString
          .replace(/[\u0000-\u001F\u007F-\u009F]/g, '') // Remove control characters
          .replace(/,\s*}/g, '}') // Remove trailing commas
          .replace(/,\s*]/g, ']'); // Remove trailing commas in arrays
        
        console.log('Cleaned JSON:', cleanedJson);
        
        const toolCall = JSON.parse(cleanedJson);
        console.log('Parsed tool call:', JSON.stringify(toolCall, null, 2));
        
        if (toolCall.method === 'tools/call' && toolCall.params) {
          const { name, arguments: args } = toolCall.params;
          
          // Handle missing or undefined arguments - default to empty object for tools that don't need params
          let toolArgs = args;
          if (args === undefined || args === null) {
            toolArgs = {};
          }
          
          // Skip if arguments are invalid (not an object)
          if (typeof toolArgs !== 'object') {
            console.warn(`Skipping tool call ${name} with invalid arguments type:`, typeof toolArgs);
            continue;
          }
          
          // Skip tool calls with placeholder values
          const argString = JSON.stringify(toolArgs);
          if (argString.includes('<insert') || argString.includes('placeholder') || argString.includes('example')) {
            console.warn(`Skipping tool call ${name} with placeholder arguments:`, toolArgs);
            continue;
          }
          
          console.log(`=== Executing MCP Tool: ${name} ===`);
          console.log('Tool Arguments:', JSON.stringify(toolArgs, null, 2));
          
          const result = await this.mcpClient.findAndCallTool(name, toolArgs);
          
          console.log('MCP Tool Result:', JSON.stringify(result.data, null, 2));
          console.log(`=== Tool ${name} Complete ===`);
          
          // Store the tool result
          toolResults.push({ tool: name, result: result.data });
          
          // Debug: Log the full result structure to understand what we're getting
          console.log(`=== Debug: Full Tool Result Structure for ${name} ===`);
          console.log('Result type:', typeof result.data);
          console.log('Result keys:', result.data ? Object.keys(result.data) : 'null');
          console.log('Full result:', JSON.stringify(result.data, null, 2));
          console.log('==================================================');
          
          // Extract GeoJSON objects from the result
          const extractedGeoJson = this.extractGeoJsonFromResult(result.data);
          if (extractedGeoJson) {
            geoJsonObjects.push({ tool: name, geoJson: extractedGeoJson });
            console.log(`✓ Extracted GeoJSON from ${name}:`, JSON.stringify(extractedGeoJson, null, 2));
          } else {
            console.log(`✗ No GeoJSON found in result from ${name}`);
          }
          
          results += `\nTool: ${name}\nResult: ${JSON.stringify(result.data, null, 2)}\n`;
        } else {
          console.log('Tool call missing method or params, skipping');
        }
      } catch (error) {
        console.error('Error executing tool call:', error);
        results += `\nTool execution error: ${error instanceof Error ? error.message : String(error)}\n`;
      }
    }

    console.log('=== Tool Processing Complete ===');
    console.log('Total results length:', results.length);
    console.log('GeoJSON objects found:', geoJsonObjects.length);
    
    return {
      hasToolCalls: results.length > 0,
      results,
      toolResults,
      geoJsonObjects
    };
  }

  /**
   * Extract GeoJSON objects from tool results
   */
  private extractGeoJsonFromResult(result: any): any | null {
    console.log('=== GeoJSON Extraction Debug ===');
    console.log('Input result type:', typeof result);
    console.log('Input result:', JSON.stringify(result, null, 2));

    if (!result) {
      console.log('Result is null/undefined');
      return null;
    }

    // Check if the result itself is a GeoJSON object
    if (this.isGeoJson(result)) {
      console.log('✓ Root object is GeoJSON');
      return result;
    }

    // Check for MCP-style result with content array
    if (result.content && Array.isArray(result.content)) {
      console.log('📋 Found MCP-style result with content array');
      
      for (let i = 0; i < result.content.length; i++) {
        const contentItem = result.content[i];
        console.log(`Content item ${i + 1} type:`, contentItem.type);
        
        // Check text content for embedded GeoJSON
        if (contentItem.type === 'text' && contentItem.text) {
          console.log('📝 Checking text content for GeoJSON...');
          console.log('Text content:', contentItem.text);
          
          // Try to parse as JSON
          try {
            const parsed = JSON.parse(contentItem.text);
            if (this.isGeoJson(parsed)) {
              console.log('✅ Found GeoJSON in text content!');
              return parsed;
            }
          } catch (e) {
            console.log('❌ Text content is not valid JSON');
          }
        }
        
        // Check resource links for GeoJSON
        if (contentItem.type === 'resource_link' && 
            contentItem.mimeType === 'application/geo+json' && 
            contentItem.uri?.startsWith('data:application/geo+json;base64,')) {
          console.log('🔗 Found GeoJSON resource link');
          
          try {
            const base64Data = contentItem.uri.split(',')[1];
            const jsonString = Buffer.from(base64Data, 'base64').toString('utf-8');
            const parsed = JSON.parse(jsonString);
            
            if (this.isGeoJson(parsed)) {
              console.log('✅ Successfully decoded GeoJSON from resource link!');
              return parsed;
            }
          } catch (e) {
            console.log('❌ Failed to decode base64 GeoJSON:', e);
          }
        }
      }
    }

    // Check if result contains GeoJSON in common properties
    const geoJsonProps = ['geojson', 'geoJson', 'GeoJSON', 'geometry', 'features', 'data', 'geom', 'geo'];
    
    for (const prop of geoJsonProps) {
      if (result[prop]) {
        console.log(`Checking property '${prop}':`, typeof result[prop]);
        if (this.isGeoJson(result[prop])) {
          console.log(`✓ Found GeoJSON in property '${prop}'`);
          return result[prop];
        }
      }
    }

    // Check if it's an array containing GeoJSON objects
    if (Array.isArray(result)) {
      console.log('Result is an array, checking items...');
      const geoJsonItems = result.filter(item => this.isGeoJson(item));
      if (geoJsonItems.length > 0) {
        console.log(`✓ Found ${geoJsonItems.length} GeoJSON items in array`);
        return geoJsonItems.length === 1 ? geoJsonItems[0] : geoJsonItems;
      }
    }

    // Recursively search nested objects
    if (typeof result === 'object') {
      console.log('Recursively searching nested objects...');
      for (const key in result) {
        if (result.hasOwnProperty(key)) {
          console.log(`Checking nested key '${key}':`, typeof result[key]);
          const nested = this.extractGeoJsonFromResult(result[key]);
          if (nested) {
            console.log(`✓ Found GeoJSON in nested key '${key}'`);
            return nested;
          }
        }
      }
    }

    console.log('✗ No GeoJSON found');
    console.log('===============================');
    return null;
  }

  /**
   * Check if an object is a valid GeoJSON
   */
  private isGeoJson(obj: any): boolean {
    if (!obj || typeof obj !== 'object') return false;

    console.log('Checking if object is GeoJSON:', obj.type, obj.coordinates ? 'has coordinates' : 'no coordinates', obj.features ? 'has features' : 'no features');

    // Check for GeoJSON type property
    if (obj.type) {
      const validTypes = ['Point', 'LineString', 'Polygon', 'MultiPoint', 
                         'MultiLineString', 'MultiPolygon', 'GeometryCollection', 
                         'Feature', 'FeatureCollection'];
      
      if (validTypes.includes(obj.type)) {
        console.log(`✓ Valid GeoJSON type: ${obj.type}`);
        return true;
      }
    }

    // Check for coordinate arrays (basic geometry check)
    if (obj.coordinates && Array.isArray(obj.coordinates)) {
      console.log('✓ Has coordinates array');
      return true;
    }

    // Check for features array (FeatureCollection)
    if (obj.features && Array.isArray(obj.features)) {
      console.log('✓ Has features array');
      return true;
    }

    // Check for geometry property (Feature object)
    if (obj.geometry && obj.geometry.type && obj.geometry.coordinates) {
      console.log('✓ Has geometry with type and coordinates');
      return true;
    }

    // Check if it's a coordinate point array [lon, lat]
    if (Array.isArray(obj) && obj.length === 2 && 
        typeof obj[0] === 'number' && typeof obj[1] === 'number') {
      console.log('✓ Looks like coordinate pair');
      return false; // Don't treat bare coordinate pairs as GeoJSON
    }

    return false;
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