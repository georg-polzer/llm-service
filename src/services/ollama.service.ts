import axios, { AxiosInstance } from 'axios';
import { EventEmitter } from 'events';
import http from 'http';
import https from 'https';

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OllamaResponse {
  model: string;
  message: OllamaMessage;
  done: boolean;
  total_duration?: number;
  load_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
}

export interface OllamaStreamResponse extends OllamaResponse {
  response?: string;
}

export interface OllamaOptions {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  num_ctx?: number;
  repeat_penalty?: number;
  seed?: number;
}

export class OllamaService extends EventEmitter {
  private baseUrl: string;
  private model: string;
  private defaultOptions: OllamaOptions;
  private httpClient: AxiosInstance;

  constructor(baseUrl: string, model: string, options: OllamaOptions = {}) {
    super();
    this.baseUrl = baseUrl.replace(/\/$/, ''); // Remove trailing slash
    this.model = model;
    this.defaultOptions = {
      temperature: 0.7,
      top_p: 0.9,
      top_k: 40,
      num_ctx: 4096,
      ...options
    };

    // Create persistent HTTP client with connection pooling and keep-alive
    this.httpClient = axios.create({
      baseURL: this.baseUrl,
      timeout: 120000, // 2 minutes timeout for LLM responses
      headers: {
        'Content-Type': 'application/json',
        'Connection': 'keep-alive'
      },
      // Enable connection pooling and keep-alive
      httpAgent: new http.Agent({
        keepAlive: true,
        keepAliveMsecs: 30000, // Keep connections alive for 30 seconds
        maxSockets: 5, // Max 5 concurrent connections
        maxFreeSockets: 2 // Keep 2 idle connections
      }),
      httpsAgent: new https.Agent({
        keepAlive: true,
        keepAliveMsecs: 30000,
        maxSockets: 5,
        maxFreeSockets: 2
      })
    });

    console.log(`Ollama service initialized with persistent connections to ${this.baseUrl}`);
  }

  /**
   * Check if Ollama server is running and model is available
   */
  async healthCheck(): Promise<boolean> {
    try {
      const response = await this.httpClient.get('/api/tags');
      const models = response.data.models || [];
      return models.some((m: any) => m.name === this.model);
    } catch (error) {
      console.error('Ollama health check failed:', error);
      return false;
    }
  }

  /**
   * Generate a response from the model
   */
  async generate(
    messages: OllamaMessage[],
    options: OllamaOptions = {},
    stream: boolean = false
  ): Promise<OllamaResponse | AsyncGenerator<OllamaStreamResponse>> {
    const requestOptions = { ...this.defaultOptions, ...options };
    
    const payload = {
      model: this.model,
      messages,
      options: requestOptions,
      stream,
      keep_alive: '5m' // Keep model loaded for 5 minutes to avoid reload delays
    };

    try {
      console.log(`=== Ollama Request (${stream ? 'streaming' : 'non-streaming'}) ===`);
      console.log('Model:', this.model);
      console.log('Keep alive: 5 minutes');
      console.log('Options:', requestOptions);

      if (stream) {
        return this.generateStream(payload);
      } else {
        const startTime = Date.now();
        const response = await this.httpClient.post('/api/chat', payload);
        const duration = Date.now() - startTime;
        
        console.log(`Ollama response received in ${duration}ms`);
        console.log('Load duration:', response.data.load_duration ? `${response.data.load_duration / 1000000}ms` : 'N/A');
        console.log('Total duration:', response.data.total_duration ? `${response.data.total_duration / 1000000}ms` : 'N/A');
        
        return response.data;
      }
    } catch (error) {
      console.error('Ollama generate error:', error);
      throw new Error(`Failed to generate response: ${error}`);
    }
  }

  /**
   * Generate streaming response
   */
  private async* generateStream(payload: any): AsyncGenerator<OllamaStreamResponse> {
    try {
      const response = await this.httpClient.post('/api/chat', payload, {
        responseType: 'stream'
      });

      let buffer = '';
      
      for await (const chunk of response.data) {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // Keep incomplete line in buffer

        for (const line of lines) {
          if (line.trim()) {
            try {
              const data = JSON.parse(line);
              yield data;
              
              if (data.done) {
                return;
              }
            } catch (parseError) {
              console.warn('Failed to parse streaming response line:', line);
            }
          }
        }
      }
    } catch (error) {
      console.error('Ollama streaming error:', error);
      throw new Error(`Failed to generate streaming response: ${error}`);
    }
  }

  /**
   * Pull a model if it doesn't exist
   */
  async pullModel(model?: string): Promise<void> {
    const modelName = model || this.model;
    
    try {
      await this.httpClient.post('/api/pull', {
        name: modelName
      });
      console.log(`Model ${modelName} pulled successfully`);
    } catch (error) {
      console.error('Failed to pull model:', error);
      throw new Error(`Failed to pull model ${modelName}: ${error}`);
    }
  }

  /**
   * List available models
   */
  async listModels(): Promise<string[]> {
    try {
      const response = await this.httpClient.get('/api/tags');
      return response.data.models?.map((m: any) => m.name) || [];
    } catch (error) {
      console.error('Failed to list models:', error);
      throw new Error(`Failed to list models: ${error}`);
    }
  }

  /**
   * Create a simple chat completion
   */
  async chat(
    userMessage: string,
    systemPrompt?: string,
    conversationHistory: OllamaMessage[] = [],
    options: OllamaOptions = {}
  ): Promise<string> {
    const messages: OllamaMessage[] = [];
    
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    
    messages.push(...conversationHistory);
    messages.push({ role: 'user', content: userMessage });

    const response = await this.generate(messages, options) as OllamaResponse;
    return response.message.content;
  }

  /**
   * Stream chat completion
   */
  async* chatStream(
    userMessage: string,
    systemPrompt?: string,
    conversationHistory: OllamaMessage[] = [],
    options: OllamaOptions = {}
  ): AsyncGenerator<string> {
    const messages: OllamaMessage[] = [];
    
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    
    messages.push(...conversationHistory);
    messages.push({ role: 'user', content: userMessage });

    const responseGenerator = await this.generate(messages, options, true) as AsyncGenerator<OllamaStreamResponse>;
    
    for await (const chunk of responseGenerator) {
      if (chunk.message?.content) {
        yield chunk.message.content;
      }
    }
  }

  /**
   * Cleanup method for graceful shutdown
   */
  async cleanup(): Promise<void> {
    // Note: axios doesn't have a built-in cleanup method, but the HTTP agents will handle cleanup automatically
    console.log('Ollama service cleanup complete');
  }
}