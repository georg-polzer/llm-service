import { EventEmitter } from 'events';
import { spawn, ChildProcess } from 'child_process';
import axios from 'axios';

export interface MCPTool {
  name: string;
  description: string;
  inputSchema: Record<string, any>;
}

export interface MCPResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface MCPCapabilities {
  tools?: MCPTool[];
  resources?: MCPResource[];
  prompts?: Array<{
    name: string;
    description?: string;
  }>;
}

export interface MCPServer {
  name: string;
  description: string;
  type: 'stdio' | 'sse' | 'websocket' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  enabled: boolean;
}

export interface MCPMessage {
  jsonrpc: '2.0';
  id?: string | number;
  method?: string;
  params?: any;
  result?: any;
  error?: {
    code: number;
    message: string;
    data?: any;
  };
}

export interface MCPToolCall {
  name: string;
  parameters: Record<string, any>;
}

export interface MCPToolResult {
  success: boolean;
  data?: any;
  error?: string;
}

export class MCPClient extends EventEmitter {
  private servers: Map<string, MCPServerConnection> = new Map();
  private serverCapabilities: Map<string, MCPCapabilities> = new Map();
  private messageId: number = 1;

  constructor() {
    super();
  }

  /**
   * Connect to an MCP server
   */
  async connectServer(serverConfig: MCPServer): Promise<void> {
    if (!serverConfig.enabled) {
      console.log(`MCP server ${serverConfig.name} is disabled, skipping connection`);
      return;
    }

    try {
      const connection = new MCPServerConnection(serverConfig);
      await connection.connect();
      
      this.servers.set(serverConfig.name, connection);
      
      // Discover capabilities after connection
      await this.discoverCapabilities(serverConfig.name);
      
      console.log(`Connected to MCP server: ${serverConfig.name}`);
      this.emit('serverConnected', serverConfig.name);
    } catch (error) {
      console.error(`Failed to connect to MCP server ${serverConfig.name}:`, error);
      this.emit('serverError', serverConfig.name, error);
      throw error;
    }
  }

  /**
   * Discover capabilities of a connected server
   */
  private async discoverCapabilities(serverName: string): Promise<void> {
    const connection = this.servers.get(serverName);
    if (!connection || !connection.isConnected()) {
      throw new Error(`Server ${serverName} is not connected`);
    }

    try {
      const capabilities = await connection.discoverCapabilities();
      this.serverCapabilities.set(serverName, capabilities);
      console.log(`Discovered capabilities for ${serverName}:`, {
        tools: capabilities.tools?.length || 0,
        resources: capabilities.resources?.length || 0,
        prompts: capabilities.prompts?.length || 0
      });
    } catch (error) {
      console.warn(`Failed to discover capabilities for ${serverName}:`, error);
      // Set empty capabilities as fallback
      this.serverCapabilities.set(serverName, {});
    }
  }

  /**
   * Disconnect from an MCP server
   */
  async disconnectServer(serverName: string): Promise<void> {
    const connection = this.servers.get(serverName);
    if (connection) {
      await connection.disconnect();
      this.servers.delete(serverName);
      console.log(`Disconnected from MCP server: ${serverName}`);
      this.emit('serverDisconnected', serverName);
    }
  }

  /**
   * Get all available tools from connected servers
   */
  getAvailableTools(): Map<string, MCPTool[]> {
    const tools = new Map<string, MCPTool[]>();
    
    for (const [serverName, connection] of this.servers) {
      if (connection.isConnected()) {
        const capabilities = this.serverCapabilities.get(serverName);
        if (capabilities?.tools) {
          tools.set(serverName, capabilities.tools);
        }
      }
    }
    
    return tools;
  }

  /**
   * Call a tool on a specific server
   */
  async callTool(serverName: string, toolCall: MCPToolCall): Promise<MCPToolResult> {
    const connection = this.servers.get(serverName);
    
    if (!connection) {
      return {
        success: false,
        error: `MCP server ${serverName} not found or not connected`
      };
    }

    if (!connection.isConnected()) {
      return {
        success: false,
        error: `MCP server ${serverName} is not connected`
      };
    }

    try {
      const result = await connection.callTool(toolCall);
      return {
        success: true,
        data: result
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Find and call a tool by name across all servers
   */
  async findAndCallTool(toolName: string, parameters: Record<string, any>): Promise<MCPToolResult> {
    for (const [serverName, connection] of this.servers) {
      if (connection.isConnected()) {
        const capabilities = this.serverCapabilities.get(serverName);
        const tool = capabilities?.tools?.find((t: MCPTool) => t.name === toolName);
        
        if (tool) {
          return await this.callTool(serverName, { name: toolName, parameters });
        }
      }
    }

    return {
      success: false,
      error: `Tool ${toolName} not found in any connected MCP server`
    };
  }

  /**
   * Get system prompt that describes available capabilities
   */
  getCapabilitiesPrompt(): string {
    let prompt = '\n\nYou have access to the following capabilities:\n\n';
    
    for (const [serverName, connection] of this.servers) {
      if (connection.isConnected()) {
        const config = connection.getServerConfig();
        const capabilities = this.serverCapabilities.get(serverName);
        
        prompt += `**${config.name}**: ${config.description}\n`;
        
        if (capabilities?.tools && capabilities.tools.length > 0) {
          prompt += 'Available tools:\n';
          for (const tool of capabilities.tools) {
            prompt += `- ${tool.name}: ${tool.description}\n`;
          }
        }
        
        prompt += '\n';
      }
    }

    prompt += 'When users ask questions that could benefit from these capabilities, use the appropriate tools to provide accurate and helpful responses.\n';
    
    return prompt;
  }

  /**
   * Disconnect all servers
   */
  async disconnectAll(): Promise<void> {
    const disconnectPromises = Array.from(this.servers.keys()).map(
      serverName => this.disconnectServer(serverName)
    );
    
    await Promise.all(disconnectPromises);
  }
}

class MCPServerConnection {
  private config: MCPServer;
  private process: ChildProcess | null = null;
  private connected: boolean = false;
  private messageQueue: Map<string | number, (value: any) => void> = new Map();

  constructor(config: MCPServer) {
    this.config = config;
  }

  async connect(): Promise<void> {
    if (this.config.type === 'stdio') {
      return this.connectStdio();
    } else if (this.config.type === 'http') {
      return this.connectHttp();
    } else {
      throw new Error(`MCP connection type ${this.config.type} not yet supported`);
    }
  }

  private async connectStdio(): Promise<void> {
    if (!this.config.command || !this.config.args) {
      throw new Error('Command and args are required for stdio connection');
    }

    return new Promise((resolve, reject) => {
      try {
        this.process = spawn(this.config.command!, this.config.args!, {
          stdio: ['pipe', 'pipe', 'pipe']
        });

        if (!this.process) {
          reject(new Error('Failed to spawn process'));
          return;
        }

        this.process.on('error', (error) => {
          console.error(`MCP server ${this.config.name} process error:`, error);
          reject(error);
        });

        this.process.on('exit', (code) => {
          console.log(`MCP server ${this.config.name} exited with code ${code}`);
          this.connected = false;
        });

        if (this.process.stdout) {
          this.process.stdout.on('data', (data) => {
            this.handleMessage(data.toString());
          });
        }

        if (this.process.stderr) {
          this.process.stderr.on('data', (data) => {
            console.error(`MCP server ${this.config.name} stderr:`, data.toString());
          });
        }

        // Initialize connection
        this.sendMessage({
          jsonrpc: '2.0',
          id: 'init',
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: {}
            },
            clientInfo: {
              name: 'llm-service',
              version: '1.0.0'
            }
          }
        }).then(() => {
          this.connected = true;
          resolve();
        }).catch(reject);

      } catch (error) {
        reject(error);
      }
    });
  }

  private async connectHttp(): Promise<void> {
    if (!this.config.url) {
      throw new Error('URL is required for HTTP connection');
    }

    try {
      // For HTTP MCP servers, we'll assume they're available if the URL is reachable
      // and not worry about specific endpoints since MCP servers may have different structures
      this.connected = true;
      console.log(`Connected to HTTP MCP server: ${this.config.name} at ${this.config.url}`);
    } catch (error) {
      throw new Error(`Failed to connect to HTTP MCP server at ${this.config.url}: ${error}`);
    }
  }

  async disconnect(): Promise<void> {
    if (this.process) {
      this.process.kill();
      this.process = null;
    }
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getServerConfig(): MCPServer {
    return this.config;
  }

  async callTool(toolCall: MCPToolCall): Promise<any> {
    if (this.config.type === 'stdio') {
      const message: MCPMessage = {
        jsonrpc: '2.0',
        id: `tool_${Date.now()}`,
        method: 'tools/call',
        params: {
          name: toolCall.name,
          arguments: toolCall.parameters
        }
      };

      return this.sendMessage(message);
    } else if (this.config.type === 'http') {
      return this.callHttpTool(toolCall);
    } else {
      throw new Error(`Tool calling not supported for connection type: ${this.config.type}`);
    }
  }

  /**
   * Discover capabilities of the connected server
   */
  async discoverCapabilities(): Promise<MCPCapabilities> {
    if (this.config.type === 'stdio') {
      return this.discoverStdioCapabilities();
    } else if (this.config.type === 'http') {
      return this.discoverHttpCapabilities();
    } else {
      throw new Error(`Capability discovery not supported for connection type: ${this.config.type}`);
    }
  }

  private async discoverStdioCapabilities(): Promise<MCPCapabilities> {
    try {
      const toolsMessage: MCPMessage = {
        jsonrpc: '2.0',
        id: `tools_list_${Date.now()}`,
        method: 'tools/list',
        params: {}
      };

      const toolsResult = await this.sendMessage(toolsMessage);
      
      return {
        tools: toolsResult?.tools || []
      };
    } catch (error) {
      console.warn(`Failed to discover stdio capabilities: ${error}`);
      return {};
    }
  }

  private async discoverHttpCapabilities(): Promise<MCPCapabilities> {
    if (!this.config.url) {
      throw new Error('URL is required for HTTP capability discovery');
    }

    try {
      // Use proper MCP JSON-RPC protocol
      const response = await axios.post(`${this.config.url}/mcp`, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {}
      }, {
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream'
        }
      });

      // Handle both direct JSON response and server-sent events format
      let data = response.data;
      
      // If response is in SSE format, extract the JSON data
      if (typeof data === 'string' && data.includes('data: {')) {
        const dataMatch = data.match(/data: ({.*})/);
        if (dataMatch && dataMatch[1]) {
          data = JSON.parse(dataMatch[1]);
        }
      }

      if (data.result && Array.isArray(data.result.tools)) {
        return {
          tools: data.result.tools
        };
      }

      console.warn(`Unexpected tools/list response format from ${this.config.name}`);
      return {};
    } catch (error) {
      console.warn(`Failed to discover HTTP capabilities: ${error}`);
      return {};
    }
  }

  private async callHttpTool(toolCall: MCPToolCall): Promise<any> {
    if (!this.config.url) {
      throw new Error('URL is required for HTTP tool calls');
    }

    try {
      const response = await axios.post(`${this.config.url}/mcp`, {
        jsonrpc: '2.0',
        id: `tool_${Date.now()}`,
        method: 'tools/call',
        params: {
          name: toolCall.name,
          arguments: toolCall.parameters
        }
      }, {
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream'
        }
      });

      // Handle both direct JSON response and server-sent events format
      let data = response.data;
      
      // If response is in SSE format, extract the JSON data
      if (typeof data === 'string' && data.includes('data: {')) {
        const dataMatch = data.match(/data: ({.*})/);
        if (dataMatch && dataMatch[1]) {
          data = JSON.parse(dataMatch[1]);
        }
      }
      
      return data.result || data;
    } catch (error) {
      throw new Error(`HTTP tool call failed: ${error}`);
    }
  }

  private async sendMessage(message: MCPMessage): Promise<any> {
    if (this.config.type !== 'stdio') {
      throw new Error('sendMessage only works with stdio connections');
    }

    return new Promise((resolve, reject) => {
      if (!this.process || !this.process.stdin) {
        reject(new Error('MCP server process not available'));
        return;
      }

      const messageStr = JSON.stringify(message) + '\n';
      
      if (message.id) {
        this.messageQueue.set(message.id, resolve);
      }

      this.process.stdin.write(messageStr, (error) => {
        if (error) {
          reject(error);
        } else if (!message.id) {
          resolve(undefined);
        }
      });

      // Set timeout for response
      setTimeout(() => {
        if (message.id && this.messageQueue.has(message.id)) {
          this.messageQueue.delete(message.id);
          reject(new Error(`MCP server ${this.config.name} response timeout`));
        }
      }, 30000);
    });
  }

  private handleMessage(data: string): void {
    const lines = data.trim().split('\n');
    
    for (const line of lines) {
      if (!line.trim()) continue;
      
      try {
        const message: MCPMessage = JSON.parse(line);
        
        if (message.id && this.messageQueue.has(message.id)) {
          const resolve = this.messageQueue.get(message.id);
          this.messageQueue.delete(message.id);
          
          if (resolve) {
            if (message.error) {
              resolve(Promise.reject(new Error(message.error.message)));
            } else {
              resolve(message.result);
            }
          }
        }
      } catch (error) {
        console.error(`Failed to parse MCP message from ${this.config.name}:`, line, error);
      }
    }
  }
}