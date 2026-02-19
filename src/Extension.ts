import * as vscode from "vscode";
import * as path from "path";

import {
	LanguageClient,
	LanguageClientOptions,
	ServerOptions,
	TransportKind
} from "vscode-languageclient/node";

let client: LanguageClient;
let statusBar: vscode.StatusBarItem;
let statusBarTimeoutId: NodeJS.Timeout | null;

const extensionName = "unreal-widget-markup";

export function activate(context: vscode.ExtensionContext) {
	const serverModule = context.asAbsolutePath(
		path.join("out", "Server.js")
	);
	const debugOptions = { execArgv: ["--nolazy", "--inspect=6009"] };

	const serverOptions: ServerOptions = {
		run: { module: serverModule, transport: TransportKind.ipc },
		debug: {
			module: serverModule,
			transport: TransportKind.ipc,
			options: debugOptions
		}
	};

	const clientOptions: LanguageClientOptions = {
		documentSelector: [{ scheme: "file", language: "unrealwidgetmarkup" }],
		synchronize: {
			fileEvents: vscode.workspace.createFileSystemWatcher("**/.clientrc")
		}
	};

	client = new LanguageClient(
		"UnrealWidgetMarkup",
		"Unreal Widget Markup",
		serverOptions,
		clientOptions
	);

	statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
	context.subscriptions.push(statusBar);

	const synchronizeSettings = () => {
		client.sendNotification("custom/server/synchronizeSettings", {
			intellisenseDataPath: vscode.workspace.getConfiguration(extensionName).get("intellisenseDataPath")
		})
	};

	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(extensionName)) {
				synchronizeSettings();
			}
		})
	);

	client.onReady().then(() => {
		client.onNotification("custom/client/showStatusBarMessage", (params) => {
			if (statusBarTimeoutId != null) {
				clearTimeout(statusBarTimeoutId);
				statusBarTimeoutId = null;
			}
			statusBar.text = params.message;
			statusBar.show();
			statusBarTimeoutId = setTimeout(() => {
				statusBarTimeoutId = null;
				statusBar.hide();
			}, params.seconds * 1000);
		});
		synchronizeSettings();
	});

	client.start();
}

export function deactivate(): Thenable<void> | undefined {
	if (!client) {
		return undefined;
	}
	return client.stop();
}
