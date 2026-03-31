/**
 * Payload builders for AI agent requests
 */

import * as vscode from 'vscode';
import { Note, AgentContext, AgentRequest } from '../types';

export class PayloadBuilder {
  /**
   * Build context for a single note
   */
  static async buildContext(note: Note): Promise<AgentContext> {
    const config = vscode.workspace.getConfiguration('commentary.agent');
    const contextLines = config.get<number>('contextLines', 6);

    // Get the document
    const uri = vscode.Uri.parse(note.file);
    let contextBefore = '';
    let contextAfter = '';
    let fullDocument: string | undefined;
    let calculatedLines: { start: number; end: number } | undefined;

    try {
      const document = await vscode.workspace.openTextDocument(uri);
      fullDocument = document.getText();

      // If we don't have line numbers, calculate them by finding the exact quote
      if (!note.lines && note.quote.exact) {
        const text = document.getText();
        const quoteIndex = text.indexOf(note.quote.exact);
        if (quoteIndex !== -1) {
          const startPos = document.positionAt(quoteIndex);
          const endPos = document.positionAt(quoteIndex + note.quote.exact.length);
          calculatedLines = {
            start: startPos.line + 1, // 1-indexed for display
            end: endPos.line + 1,
          };
        }
      }

      // Use existing or calculated line numbers
      const lines = note.lines || calculatedLines;

      // Calculate context lines based on position
      if (lines) {
        const startLine = Math.max(0, lines.start - contextLines - 1);
        const endLine = Math.min(document.lineCount - 1, lines.end + contextLines);

        const beforeRange = new vscode.Range(startLine, 0, lines.start - 1, 0);
        const afterRange = new vscode.Range(
          lines.end,
          0,
          endLine,
          document.lineAt(Math.min(endLine, document.lineCount - 1)).text.length
        );

        contextBefore = document.getText(beforeRange);
        contextAfter = document.getText(afterRange);

        // Update the note with calculated lines if they weren't there
        if (!note.lines && calculatedLines) {
          note.lines = calculatedLines;
        }
      } else {
        // Fallback: Use position-based context
        const beforePos = Math.max(0, note.position.start - 200);
        const afterPos = Math.min(fullDocument.length, note.position.end + 200);

        contextBefore = fullDocument.substring(beforePos, note.position.start);
        contextAfter = fullDocument.substring(note.position.end, afterPos);
      }
    } catch (error) {
      console.error('Failed to read document for context:', error);
    }

    return {
      note,
      contextBefore,
      contextAfter,
      fullDocument,
    };
  }

  /**
   * Get the user-configured system prompt prefix, or empty.
   */
  private static getSystemPrompt(): string {
    const config = vscode.workspace.getConfiguration('commentary.agent');
    const custom = config.get<string>('systemPrompt', '');
    return (custom && custom.trim().length > 0) ? custom.trim() : '';
  }

  /**
   * Build request for single comment
   */
  static async buildSingleRequest(note: Note): Promise<AgentRequest> {
    const context = await this.buildContext(note);

    return {
      contexts: [note.isDocumentLevel ? context : { ...context, fullDocument: undefined }],
      instruction: this.getSystemPrompt(),
    };
  }

  /**
   * Build request for multiple comments
   */
  static async buildMultipleRequest(notes: Note[]): Promise<AgentRequest> {
    const contexts = await Promise.all(notes.map((note) => this.buildContext(note)));

    return {
      contexts,
      instruction: this.getSystemPrompt(),
    };
  }

  /**
   * Get workspace-relative path, falling back to absolute.
   */
  private static getFilePath(fileUri: string): string {
    try {
      const uri = vscode.Uri.parse(fileUri);
      const rel = vscode.workspace.asRelativePath(uri, false);
      if (rel !== uri.fsPath) {
        return rel;
      }
      return uri.fsPath;
    } catch {
      return fileUri;
    }
  }

  /**
   * Build a Cursor-style @file:line-line reference
   */
  private static buildFileRef(note: Note): string {
    const filePath = this.getFilePath(note.file);

    if (note.isDocumentLevel) {
      return `@${filePath}`;
    }

    if (note.lines) {
      return note.lines.start === note.lines.end
        ? `@${filePath}:${note.lines.start}`
        : `@${filePath}:${note.lines.start}-${note.lines.end}`;
    }

    return `@${filePath}`;
  }

  /**
   * Format a request as a readable prompt for the AI agent.
   * Uses Cursor-native @file:line references for maximum integration.
   */
  static formatAsPrompt(request: AgentRequest): string {
    const parts: string[] = [];

    if (request.instruction) {
      parts.push(request.instruction, '');
    }

    for (const ctx of request.contexts) {
      const ref = this.buildFileRef(ctx.note);
      parts.push(`${ref}\n${ctx.note.text}`);
      parts.push('');
    }

    return parts.join('\n');
  }
}
