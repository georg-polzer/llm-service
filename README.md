# LLM Service with MCP Integration

A TypeScript/Node.js service that wraps Ollama's Mistral 7B model and integrates it with Model Context Protocol (MCP) capabilities, specifically designed for geospatial analytics. This service provides a REST API that your web interface can use to interact with the enhanced LLM.

## Features

- **Ollama Integration**: Direct integration with Ollama's Mistral 7B model
- **MCP Support**: Configurable Model Context Protocol server connections
- **Geospatial Capabilities**: Built-in support for geospatial analytics tools
- **REST API**: Clean HTTP endpoints for web interface integration
- **Streaming Support**: Real-time streaming responses
- **Configurable**: JSON-based configuration for easy extension
- **TypeScript**: Full type safety and excellent developer experience

## Architecture

```
Web Interface → LLM Service → Ollama (Mistral 7B)
                     ↓
                MCP Servers (Geospatial tools)
```

## Quick Start

### Prerequisites

1. **Node.js 18+** installed
2. **Ollama** running locally with Mistral 7B model
3. **Your geospatial MCP server** running

### Installation

```bash
# Clone or download the project
cd llm-service

# Install dependencies
npm install

# Copy environment configuration
cp .env.example .env

# Build the project
npm run build

# Start the service
npm start
```

### Development Mode

```bash
# Run in development mode with hot reload
npm run dev
```

## Configuration

### Service Configuration (`config/service-config.json`)

```json
{
  "server": {
    "port": 3000,
    "host": "localhost",
    "cors": {
      "enabled": true,
      "origins": ["http://localhost:3000", "http://localhost:5173"]
    }
  },
  "ollama": {
    "baseUrl": "http://localhost:11434",
    "model": "mistral:7b",
    "options": {
      "temperature": 0.7,
      "top_p": 0.9,
      "top_k": 40,
      "num_ctx": 4096
    }
  },
  "mcp": {
    "configPath": "./config/mcp-capabilities.json",
    "connectionTimeout": 30000,
    "retryAttempts": 3
  }
}
```

### MCP Capabilities Configuration (`config/mcp-capabilities.json`)

This file defines your MCP servers and their capabilities:

```json
{
  "mcpServers": [
    {
      "name": "geospatial-mcp",
      "description": "Provides geospatial analytics capabilities",
      "type": "stdio",
      "command": "node",
      "args": ["path/to/your/geospatial-mcp/index.js"],
      "enabled": true,
      "capabilities": {
        "tools": [
          {
            "name": "spatial_analysis",
            "description": "Perform spatial analysis operations",
            "parameters": {
              "geometry": "GeoJSON geometry object",
              "operation": "Type of spatial operation"
            }
          }
        ]
      }
    }
  ],
  "toolCategories": {
    "geospatial": ["spatial_analysis", "geocoding", "route_calculation"]
  },
  "systemPrompts": {
    "geospatial": "You have access to advanced geospatial analysis capabilities..."
  }
}
```

**Important**: Update the `args` field with the actual path to your geospatial MCP server.

## API Endpoints

### POST /api/chat

Send a chat message to the LLM with optional tool usage.

```bash
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{
    "message": "What is the distance between New York and Los Angeles?",
    "useTools": true,
    "categories": ["geospatial"]
  }'
```

Response:
```json
{
  "response": "The distance between New York and Los Angeles is approximately 2,445 miles...",
  "toolsUsed": [
    {
      "tool": "route_calculation",
      "result": { "distance": 2445, "duration": "40h 30m" }
    }
  ],
  "conversationHistory": [...]
}
```

### POST /api/chat/stream

Stream chat responses in real-time.

```bash
curl -X POST http://localhost:3000/api/chat/stream \
  -H "Content-Type: application/json" \
  -d '{
    "message": "Analyze the terrain around Mount Everest",
    "useTools": true
  }'
```

### GET /api/capabilities

Get available tools and capabilities.

```bash
curl http://localhost:3000/api/capabilities
```

### POST /api/tools/:toolName

Execute a specific tool directly.

```bash
curl -X POST http://localhost:3000/api/tools/geocoding \
  -H "Content-Type: application/json" \
  -d '{
    "parameters": {
      "query": "1600 Pennsylvania Avenue, Washington DC"
    }
  }'
```

### GET /api/health

Health check endpoint.

```bash
curl http://localhost:3000/api/health
```

## Web Interface Integration

To integrate with your web interface, you can use the REST API. Here's a simple example:

```javascript
// Send a chat message
async function sendMessage(message) {
  const response = await fetch('http://localhost:3000/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message,
      useTools: true,
      categories: ['geospatial']
    })
  });
  
  return await response.json();
}

// Stream a chat response
async function streamMessage(message, onChunk) {
  const response = await fetch('http://localhost:3000/api/chat/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message,
      useTools: true
    })
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    
    const chunk = decoder.decode(value);
    const lines = chunk.split('\\n');
    
    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const data = JSON.parse(line.slice(6));
        if (data.content) {
          onChunk(data.content);
        }
      }
    }
  }
}
```

## Adding New MCP Capabilities

To add new MCP servers:

1. **Add server configuration** to `config/mcp-capabilities.json`:

```json
{
  "name": "weather-mcp",
  "description": "Weather data and forecasting",
  "type": "stdio",
  "command": "python",
  "args": ["path/to/weather-mcp/main.py"],
  "enabled": true,
  "capabilities": {
    "tools": [
      {
        "name": "get_weather",
        "description": "Get current weather for a location",
        "parameters": {
          "location": "Location name or coordinates"
        }
      }
    ]
  }
}
```

2. **Add to tool categories**:

```json
{
  "toolCategories": {
    "geospatial": ["spatial_analysis", "geocoding"],
    "weather": ["get_weather", "forecast"]
  }
}
```

3. **Add system prompt**:

```json
{
  "systemPrompts": {
    "weather": "You can access real-time weather data and forecasts..."
  }
}
```

4. **Restart the service** to load the new configuration.

## Ollama Setup

Make sure Ollama is running with the Mistral 7B model:

```bash
# Install Ollama (if not already installed)
# Visit: https://ollama.ai

# Pull Mistral 7B model
ollama pull mistral:7b

# Start Ollama (usually runs automatically)
ollama serve
```

## Troubleshooting

### Service won't start
- Check if Ollama is running on `http://localhost:11434`
- Verify the Mistral 7B model is available: `ollama list`
- Check if your MCP server paths are correct in the config

### MCP connections failing
- Ensure your MCP server executable/script is working independently
- Check file paths in the MCP configuration
- Review the service logs for detailed error messages

### Tool execution errors
- Verify your MCP server implements the expected tool interface
- Check tool parameter formats match your MCP server expectations
- Test tools directly via the `/api/tools/:toolName` endpoint

## Development

### Project Structure

```
src/
├── services/
│   ├── ollama.service.ts     # Ollama integration
│   └── llm.service.ts        # Main LLM service
├── mcp/
│   ├── mcp-client.ts         # MCP protocol client
│   └── config-manager.ts     # Configuration management
├── routes/
│   └── api.routes.ts         # REST API routes
└── server.ts                 # Express server setup

config/
├── service-config.json       # Service configuration
└── mcp-capabilities.json     # MCP servers and tools
```

### Available Scripts

- `npm run build` - Compile TypeScript to JavaScript
- `npm run dev` - Run in development mode with hot reload
- `npm run type-check` - Run TypeScript type checking
- `npm run lint` - Run ESLint
- `npm run lint:fix` - Fix ESLint issues automatically

## License

MIT License - feel free to modify and extend for your use case!