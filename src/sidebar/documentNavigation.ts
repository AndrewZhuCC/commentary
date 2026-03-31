/**
 * Service for handling document navigation and comment reveal operations
 * Extracted from commands.ts for better testability and maintainability
 */

import * as vscode from 'vscode';
import { Note } from '../types';
import { MarkdownWebviewProvider } from '../preview/markdownWebview';
import { OverlayHost } from '../preview/overlayHost';

/**
 * Configuration for timing delays when revealing comments
 */
export interface RevealTimingConfig {
  /** Delay when opening a new document (ms) */
  newDocumentDelay: number;
  /** Delay when switching to an existing document (ms) */
  existingDocumentDelay: number;
}

/**
 * Default timing configuration optimized for webview initialization
 */
export const DEFAULT_TIMING_CONFIG: RevealTimingConfig = {
  newDocumentDelay: 1000,
  existingDocumentDelay: 500,
};

const HIGHLIGHT_DECORATION = vscode.window.createTextEditorDecorationType({
  backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
  borderColor: new vscode.ThemeColor('editor.findMatchHighlightBorder'),
  borderWidth: '1px',
  borderStyle: 'solid',
});

function isMarkdown(uri: string): boolean {
  return uri.endsWith('.md') || uri.endsWith('.markdown');
}

/**
 * Service for navigating to documents and revealing comments
 */
export class DocumentNavigationService {
  constructor(
    private webviewProvider: MarkdownWebviewProvider,
    private overlayHost: OverlayHost,
    private timingConfig: RevealTimingConfig = DEFAULT_TIMING_CONFIG
  ) {}

  /**
   * Get webview panels map from OverlayHost
   * This is a workaround for accessing private members - ideally OverlayHost would expose this
   */
  private getWebviewPanels(): Map<string, vscode.WebviewPanel> {
    return (this.overlayHost as unknown as { webviewPanels: Map<string, vscode.WebviewPanel> }).webviewPanels;
  }

  /**
   * Open or reveal a document — markdown in webview, others in readonly editor
   */
  async ensureDocumentOpen(documentUri: string): Promise<vscode.WebviewPanel | vscode.TextEditor | undefined> {
    if (isMarkdown(documentUri)) {
      return this.ensureMarkdownOpen(documentUri);
    }
    return this.ensureEditorOpen(documentUri);
  }

  private async ensureMarkdownOpen(documentUri: string): Promise<vscode.WebviewPanel | undefined> {
    const panels = this.getWebviewPanels();
    const existingPanel = panels.get(documentUri);

    if (existingPanel) {
      existingPanel.reveal(vscode.ViewColumn.One, false);
      return existingPanel;
    }

    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(documentUri));
      await this.webviewProvider.openMarkdown(doc);
      return panels.get(documentUri);
    } catch (error) {
      console.error('[DocumentNavigationService] Failed to open markdown:', error);
      return undefined;
    }
  }

  private async ensureEditorOpen(documentUri: string): Promise<vscode.TextEditor | undefined> {
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(documentUri));
      const editor = await vscode.window.showTextDocument(doc, {
        preview: false,
        viewColumn: vscode.ViewColumn.One,
      });
      await vscode.commands.executeCommand('workbench.action.files.setActiveEditorReadonlyInSession');
      return editor;
    } catch (error) {
      console.error('[DocumentNavigationService] Failed to open editor:', error);
      return undefined;
    }
  }

  /**
   * Wait for a document's webview to be ready
   */
  async waitForDocumentReady(documentUri: string, wasAlreadyOpen: boolean): Promise<void> {
    if (!isMarkdown(documentUri)) {
      return;
    }
    const delay = wasAlreadyOpen
      ? this.timingConfig.existingDocumentDelay
      : this.timingConfig.newDocumentDelay;

    await new Promise(resolve => setTimeout(resolve, delay));
  }

  /**
   * Show an edit bubble for a comment (markdown webview only)
   */
  async showEditBubbleForComment(
    documentUri: string,
    note: Note,
    shouldScroll: boolean = true
  ): Promise<boolean> {
    const panels = this.getWebviewPanels();
    const panel = panels.get(documentUri);

    if (!panel) {
      return false;
    }

    const messageType = note.isDocumentLevel ? 'showEditBubbleForDocument' : 'showEditBubble';

    try {
      await panel.webview.postMessage({
        type: messageType,
        note: note,
        shouldScroll: shouldScroll,
      });
      return true;
    } catch (error) {
      console.error('[DocumentNavigationService] Failed to post message to webview:', error);
      return false;
    }
  }

  /**
   * Highlight a comment's range in a text editor (non-markdown files)
   */
  private async highlightInEditor(note: Note): Promise<boolean> {
    const editor = vscode.window.visibleTextEditors.find(
      (e) => e.document.uri.toString() === note.file
    );
    if (!editor) {
      return false;
    }

    if (note.isDocumentLevel) {
      editor.revealRange(
        new vscode.Range(0, 0, editor.document.lineCount - 1, 0),
        vscode.TextEditorRevealType.AtTop
      );
      return true;
    }

    if (note.lines) {
      const startLine = Math.max(0, note.lines.start - 1);
      const endLine = Math.max(0, note.lines.end - 1);
      const endChar = editor.document.lineAt(Math.min(endLine, editor.document.lineCount - 1)).text.length;
      const range = new vscode.Range(startLine, 0, endLine, endChar);

      editor.setDecorations(HIGHLIGHT_DECORATION, [range]);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenter);

      setTimeout(() => editor.setDecorations(HIGHLIGHT_DECORATION, []), 3000);
      return true;
    }

    return false;
  }

  /**
   * Navigate to a comment and show its edit bubble / highlight
   */
  async navigateToComment(note: Note, shouldScroll: boolean = true): Promise<boolean> {
    const documentUri = note.file;

    if (isMarkdown(documentUri)) {
      const panels = this.getWebviewPanels();
      const wasAlreadyOpen = panels.has(documentUri);

      const panel = await this.ensureMarkdownOpen(documentUri);
      if (!panel) {
        vscode.window.showErrorMessage('Failed to open document');
        return false;
      }

      await this.waitForDocumentReady(documentUri, wasAlreadyOpen);
      const success = await this.showEditBubbleForComment(documentUri, note, shouldScroll);
      if (!success) {
        vscode.window.showWarningMessage('Failed to show comment');
      }
      return success;
    }

    // Non-markdown: open in editor and highlight
    const editor = await this.ensureEditorOpen(documentUri);
    if (!editor) {
      vscode.window.showErrorMessage('Failed to open document');
      return false;
    }

    return this.highlightInEditor(note);
  }

  /**
   * Open a document without revealing any specific comment
   */
  async openDocument(fileUri: string): Promise<void> {
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(fileUri));
      if (isMarkdown(fileUri)) {
        await this.webviewProvider.openMarkdown(doc);
      } else {
        await vscode.window.showTextDocument(doc, {
          preview: false,
          viewColumn: vscode.ViewColumn.One,
        });
        await vscode.commands.executeCommand('workbench.action.files.setActiveEditorReadonlyInSession');
      }
    } catch (error) {
      console.error('[DocumentNavigationService] Failed to open document:', error);
      vscode.window.showErrorMessage(`Failed to open document: ${error}`);
    }
  }
}
