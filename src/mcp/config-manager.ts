import * as fs from 'fs';
import * as path from 'path';
import { MCPServer } from './mcp-client.js';

export interface ServiceConfig {
  server: {
    port: number;
    host: string;
    cors: {
      enabled: boolean;
      origins: string[];
    };
  };
  ollama: {
    baseUrl: string;
    model: string;
    options: {
      temperature: number;
      top_p: number;
      top_k: number;
      num_ctx: number;
    };
  };
  mcp: {
    configPath: string;
    connectionTimeout: number;
    retryAttempts: number;
  };
  logging: {
    level: string;
    format: string;
    file: string;
  };
}

export interface MCPCapabilitiesConfig {
  mcpServers: MCPServer[];
  systemPrompts: Record<string, string>;
}

export class ConfigManager {
  private serviceConfig: ServiceConfig;
  private mcpConfig: MCPCapabilitiesConfig;
  private configDir: string;

  constructor(configDir: string = './config') {
    this.configDir = configDir;
    this.serviceConfig = this.loadServiceConfig();
    this.mcpConfig = this.loadMCPConfig();
  }

  private loadServiceConfig(): ServiceConfig {
    const configPath = path.join(this.configDir, 'service-config.json');
    
    try {
      const configData = fs.readFileSync(configPath, 'utf8');
      return JSON.parse(configData);
    } catch (error) {
      console.error(`Failed to load service config from ${configPath}:`, error);
      throw new Error(`Service configuration not found or invalid: ${configPath}`);
    }
  }

  private loadMCPConfig(): MCPCapabilitiesConfig {
    const configPath = path.resolve(this.configDir, this.serviceConfig.mcp.configPath.replace('./config/', ''));
    
    try {
      const configData = fs.readFileSync(configPath, 'utf8');
      return JSON.parse(configData);
    } catch (error) {
      console.error(`Failed to load MCP config from ${configPath}:`, error);
      throw new Error(`MCP configuration not found or invalid: ${configPath}`);
    }
  }

  /**
   * Get service configuration
   */
  getServiceConfig(): ServiceConfig {
    return this.serviceConfig;
  }

  /**
   * Get MCP configuration
   */
  getMCPConfig(): MCPCapabilitiesConfig {
    return this.mcpConfig;
  }

  /**
   * Get enabled MCP servers
   */
  getEnabledMCPServers(): MCPServer[] {
    return this.mcpConfig.mcpServers.filter(server => server.enabled);
  }

  /**
   * Get system prompt for a category or default
   */
  getSystemPrompt(category: string = 'default'): string {
    return this.mcpConfig.systemPrompts[category] || this.mcpConfig.systemPrompts['default'] || '';
  }

  /**
   * Get all available system prompt categories
   */
  getCategories(): string[] {
    return Object.keys(this.mcpConfig.systemPrompts);
  }

  /**
   * Reload configurations
   */
  reload(): void {
    try {
      this.serviceConfig = this.loadServiceConfig();
      this.mcpConfig = this.loadMCPConfig();
      console.log('Configuration reloaded successfully');
    } catch (error) {
      console.error('Failed to reload configuration:', error);
      throw error;
    }
  }

  /**
   * Validate configuration
   */
  validate(): { valid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Validate service config
    if (!this.serviceConfig.server?.port) {
      errors.push('Server port is required');
    }

    if (!this.serviceConfig.ollama?.baseUrl) {
      errors.push('Ollama base URL is required');
    }

    if (!this.serviceConfig.ollama?.model) {
      errors.push('Ollama model is required');
    }

    // Validate MCP config
    if (!Array.isArray(this.mcpConfig.mcpServers)) {
      errors.push('MCP servers must be an array');
    }

    for (const server of this.mcpConfig.mcpServers) {
      if (!server.name) {
        errors.push('MCP server name is required');
      }

      if (server.type === 'stdio') {
        if (!server.command) {
          errors.push(`MCP server ${server.name} command is required for stdio connection`);
        }

        if (!Array.isArray(server.args)) {
          errors.push(`MCP server ${server.name} args must be an array for stdio connection`);
        }
      } else if (server.type === 'http') {
        if (!server.url) {
          errors.push(`MCP server ${server.name} url is required for HTTP connection`);
        }
      } else if (['sse', 'websocket'].includes(server.type)) {
        if (!server.url) {
          errors.push(`MCP server ${server.name} url is required for ${server.type} connection`);
        }
      }
    }

    return {
      valid: errors.length === 0,
      errors
    };
  }

  /**
   * Add a new MCP server configuration
   */
  addMCPServer(server: MCPServer): void {
    this.mcpConfig.mcpServers.push(server);
    this.saveMCPConfig();
  }

  /**
   * Remove an MCP server configuration
   */
  removeMCPServer(serverName: string): boolean {
    const index = this.mcpConfig.mcpServers.findIndex(s => s.name === serverName);
    if (index !== -1) {
      this.mcpConfig.mcpServers.splice(index, 1);
      this.saveMCPConfig();
      return true;
    }
    return false;
  }

  /**
   * Update an MCP server configuration
   */
  updateMCPServer(serverName: string, updates: Partial<MCPServer>): boolean {
    const server = this.mcpConfig.mcpServers.find(s => s.name === serverName);
    if (server) {
      Object.assign(server, updates);
      this.saveMCPConfig();
      return true;
    }
    return false;
  }

  /**
   * Save MCP configuration to file
   */
  private saveMCPConfig(): void {
    const configPath = path.resolve(this.configDir, this.serviceConfig.mcp.configPath.replace('./config/', ''));
    
    try {
      fs.writeFileSync(configPath, JSON.stringify(this.mcpConfig, null, 2));
      console.log('MCP configuration saved successfully');
    } catch (error) {
      console.error('Failed to save MCP configuration:', error);
      throw error;
    }
  }
}