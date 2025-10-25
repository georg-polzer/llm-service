#!/bin/bash

# LLM Service Startup Script
# This script helps set up and start the LLM service

set -e

echo "🚀 Starting LLM Service Setup..."

# Check if Node.js is installed
if ! command -v node &> /dev/null; then
    echo "❌ Node.js is not installed. Please install Node.js 18+ and try again."
    exit 1
fi

# Check Node.js version
NODE_VERSION=$(node --version | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
    echo "❌ Node.js version 18+ is required. Current version: $(node --version)"
    exit 1
fi

echo "✅ Node.js $(node --version) detected"

# Check if Ollama is running
echo "🔍 Checking Ollama status..."
if curl -s http://localhost:11434/api/tags > /dev/null 2>&1; then
    echo "✅ Ollama is running"
    
    # Check if Mistral model is available
    if curl -s http://localhost:11434/api/tags | grep -q "mistral:7b"; then
        echo "✅ Mistral 7B model is available"
    else
        echo "⚠️  Mistral 7B model not found. Attempting to pull..."
        if command -v ollama &> /dev/null; then
            ollama pull mistral:7b
            echo "✅ Mistral 7B model pulled successfully"
        else
            echo "❌ Ollama CLI not found. Please install Ollama and pull the mistral:7b model manually."
            exit 1
        fi
    fi
else
    echo "❌ Ollama is not running or not accessible at http://localhost:11434"
    echo "   Please start Ollama and ensure the Mistral 7B model is available."
    exit 1
fi

# Install dependencies if node_modules doesn't exist
if [ ! -d "node_modules" ]; then
    echo "📦 Installing dependencies..."
    npm install
    echo "✅ Dependencies installed"
fi

# Build the project
echo "🔨 Building project..."
npm run build
echo "✅ Project built successfully"

# Create .env file if it doesn't exist
if [ ! -f ".env" ]; then
    echo "📝 Creating .env file from template..."
    cp .env.example .env
    echo "✅ .env file created. You may want to customize it."
fi

# Start the service
echo "🎯 Starting LLM Service..."
echo ""
echo "Service will be available at:"
echo "  🌐 Main: http://localhost:3000"
echo "  🔧 Health: http://localhost:3000/api/health"
echo "  📊 Capabilities: http://localhost:3000/api/capabilities"
echo ""
echo "Press Ctrl+C to stop the service"
echo ""

npm start