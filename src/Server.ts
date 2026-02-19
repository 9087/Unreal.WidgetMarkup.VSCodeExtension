import * as lsp from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { URI } from "vscode-uri";
import { Class, TypeCollection, SlotCapacityPolicy, PropertyInfo, FindPropertyParams, Type } from "./Reflection"
import * as xml from "@rgrove/parse-xml";

export class Server {
	connection = lsp.createConnection(lsp.ProposedFeatures.all);
	documents: lsp.TextDocuments<TextDocument> = new lsp.TextDocuments(TextDocument);
	typeCollection: TypeCollection | null = null;
	openDocuments: TextDocument[] = []

	private safely(call: any) {
		try {
			return call();
		}
		catch (error) {
			if (error instanceof Error) {
				this.connection.sendNotification("window/showMessage", {
					type: lsp.MessageType.Error,
					message: error.message,
				});
				console.error(error);
			}
		}
	}

	private initialize() {
		this.connection.onInitialize((params) => this.onInitialize(params));
		this.connection.onInitialized((params) => this.onInitialized(params));
		this.connection.onCompletion((params) => this.onCompletion(params));
		this.connection.onCompletionResolve((item) => this.onCompletionResolve(item));
		this.connection.onDidChangeWatchedFiles((params) => this.onDidChangeWatchedFiles(params));

		this.documents.onDidOpen(async (event) => await this.onDidOpen(event));
		this.documents.onDidChangeContent(async (event) => await this.onDidChangeContent(event));
		this.documents.onDidClose((event) => this.onDidClose(event));

		this.connection.onNotification("custom/server/synchronizeSettings", async (params) => {
			this.typeCollection = TypeCollection.fromFile(URI.parse(params.intellisenseDataPath));
			this.showStatusBarMessageOnClient({message: "Intellisense Data Refreshed.", seconds: 5});
			for (const openDocument of this.openDocuments) {
				await this.onValidate(openDocument);
			}
		});
	}

	onInitialize(params: lsp.InitializeParams): lsp.InitializeResult {
		return {
			capabilities: {
				textDocumentSync: lsp.TextDocumentSyncKind.Incremental,
				completionProvider: {
					"triggerCharacters": ["<", ".", " ", "\"", "\'"],
					"resolveProvider": true
				},
			}
		};
	}

	onInitialized(params: lsp.InitializedParams) {
		this.connection.client.register(lsp.DidChangeWatchedFilesNotification.type, {
			watchers: [{
				globPattern: "**/*.unrealwidgetmarkup",
				kind: lsp.WatchKind.Create | lsp.WatchKind.Change | lsp.WatchKind.Delete,
			}]
		});
	}

	onDidChangeWatchedFiles(params: lsp.DidChangeWatchedFilesParams) {
	}

	async onDidOpen(event: lsp.TextDocumentChangeEvent<TextDocument>) {
		this.openDocuments.push(event.document);
		await this.onValidate(event.document);
	}

	async onDidChangeContent(event: lsp.TextDocumentChangeEvent<TextDocument>) {
		await this.onValidate(event.document);
	}

	onDidClose(event: lsp.TextDocumentChangeEvent<TextDocument>) {
		const foundIndex = this.openDocuments.findIndex(document => document == event.document);
		if (foundIndex >= 0) {
			this.openDocuments = this.openDocuments.slice(foundIndex, foundIndex + 1);
		}
	}

	showStatusBarMessageOnClient(params: {message: string, seconds: number}) {
		this.connection.sendNotification("custom/client/showStatusBarMessage", params);
	}

	constructor() {
		this.initialize();
		this.connection.listen();
		this.documents.listen(this.connection);
	}

	getPositionFromErrorMessage(message: string) : {line: number, character: number} | null {
    const match = message.match(/@#\[line:(\d+),col:(\d+)\]/);
		if (match && match.length >= 3) {
			const [, lineString, columnString] = match;
			return {
				line: parseInt(lineString, 10),
				character: parseInt(columnString, 10)
			};
		}
		return null;
	}

	async onValidate(textDocument: TextDocument) {
		const diagnostics: lsp.Diagnostic[] = [];

		var document: xml.XmlDocument | null = null;
		try {
			document = xml.parseXml(textDocument.getText(), {
				includeOffsets: true,
			});
		} catch (error) {
			if (error instanceof xml.XmlError) {
				const position = {line: error.line - 1, character: error.column - 1}
				diagnostics.push({
					severity: lsp.DiagnosticSeverity.Error,
					range: {start: position, end: position},
					message: error.message,
					source: "Unreal Widget Markup",
				});
			}
		}
		if (document != null) {
			const rootElements = document.children.filter((child) => { return child instanceof xml.XmlElement; });
			if (rootElements.length != 1) {
				;  // TODO
			}
			else {
				this.validateRecursively(textDocument, diagnostics, rootElements[0], null);
			}
		}
		this.connection.sendDiagnostics({uri: textDocument.uri, diagnostics: diagnostics});
	}

	validateRecursively(textDocument: TextDocument, diagnostics: lsp.Diagnostic[], element: xml.XmlElement, parent: xml.XmlElement | null) {
		if (this.typeCollection == null) {
			return;
		}
		const type_ = this.typeCollection.getType(element.name);
		var elementCount : number = 0;
		var widgetCount : number = 0;
		for (var i = 0; i < element.children.length; i++) {
			const child = element.children[i];
			if (child instanceof xml.XmlElement) {
				this.validateRecursively(textDocument, diagnostics, child, element);
				elementCount += 1;
				const childType = this.typeCollection.getType(child.name);
				if (childType instanceof Class) {
					if (childType.isChildOf("Widget")) {
						widgetCount += 1;
					}
				}
			}
		}
		if (type_ == null) {
			return;
		}
		const parentType = parent == null ? null : this.typeCollection.getType(parent.name);
		for (const attributeName in element.attributes) {
			const propertyPath = attributeName;
			const propertyInfo = type_.findPropertyByPath(propertyPath, {parentType: parentType});
			if (propertyInfo == null) {
				diagnostics.push({
					severity: lsp.DiagnosticSeverity.Error,
					range: {start: textDocument.positionAt(element.start), end: textDocument.positionAt(element.end)},
					message: `${attributeName} is not a valid property path.`,
					source: "Unreal Widget Markup",
				})
			}
			else {
				;  // TODO
			}
		}
		if (type_ instanceof Class) {
			if (type_.isChildOf("Widget")) {
				const class_ = type_;
				var maximumWidgetCount : number = -1;
				switch (class_.slotCapacityPolicy) {
					case SlotCapacityPolicy.None:
						maximumWidgetCount = 0;
						break;
					case SlotCapacityPolicy.Single:
						maximumWidgetCount = 1;
						break;
					case SlotCapacityPolicy.Multiple:
						break;
				}
				if (maximumWidgetCount >= 0) {
					if (widgetCount > maximumWidgetCount) {
						diagnostics.push({
							severity: lsp.DiagnosticSeverity.Error,
							range: {start: textDocument.positionAt(element.start), end: textDocument.positionAt(element.end)},
							message: `The maximum number of child nodes for '${class_.name}' is ${maximumWidgetCount}, but currently it is ${widgetCount}.`,
							source: "Unreal Widget Markup",
						})
					}
				}
			}
		}
	}

	findOpenDocumentByUri(uri: string) {
		for (var i = 0; i < this.openDocuments.length; i++) {
			const openDocument = this.openDocuments[i];
			if (openDocument.uri == uri) {
				return openDocument;
			}
		}
		return null;
	}

	isNameFirstCharacter(code: number): boolean {
		if ((code >= 0x41 && code <= 0x5A) || (code >= 0x61 && code <= 0x7A)) {
			return true;
		}
		if (code === 0x5F) {
			return true;
		}
		if (code === 0x3A) {
			return true;
		}
		return false;
	}

	isNameSubsequentCharacter(code: number): boolean {
		if ((code >= 0x41 && code <= 0x5A) || (code >= 0x61 && code <= 0x7A)) {
			return true;
		}
		if (code >= 0x30 && code <= 0x39) {
			return true;
		}
		if (code === 0x5F) {
			return true;
		}
		if (code === 0x2D) {
			return true;
		}
		if (code === 0x2E) {
			return true;
		}
		if (code === 0x3A) {
			return true;
		}
		return false;
	}

	backtrackToElementStart(document: TextDocument, offset: number | null) : number | null {
		if (offset == null) {
			return null;
		}
		const text = document.getText();
		var current = offset;
		var layer = 0;
		while (current > 0) {
			if (text.charAt(current - 1) == ">") {
				current--;
				if (text.charAt(current - 1) == "/") {
					current--;
					layer++;
				}
			}
			else if (text.charAt(current - 1) == "/") {
				current--;
				if (text.charAt(current - 1) == "<") {
					current--;
					layer++;
				}
			}
			else if (text.charAt(current - 1) == "<") {
				current--;
				layer--;
			}
			else {
				current--;
			}
			if (layer == -1) {
				return current;
			}
		}
		return null;
	}

	backtrackToParentElementStart(document: TextDocument, offset: number | null) : number | null {
		var current = this.backtrackToElementStart(document, offset);
		return this.backtrackToElementStart(document, current);
	}

	getTagNameByElementStartOffset(document: TextDocument, offset: number | null): string | null {
		if (offset == null) {
			return null;
		}
		const text = document.getText();
		if (text.charAt(offset) != "<") {
			return null;
		}
		const start = offset + 1;
		if (start >= text.length) {
			return null;
		}
		const code = text.charCodeAt(start);
		if (!this.isNameFirstCharacter(code)) {
			return null;
		}
		var end = start + 1;
		while (end < text.length) {
			if (this.isNameSubsequentCharacter(text.charCodeAt(end))) {
				end++;
			}
			else {
				break;
			}
		}
		return text.substring(start, end);
	}

	backtrackWhitespaceCharacter(document: TextDocument, offset: number | null) : number | null {
		if (offset == null) {
			return null;
		}
		const text = document.getText();
		var current = offset;
		while (current > 0) {
			const character = text.codePointAt(current - 1);
			if (character == null) {
				break;
			}
			if (character in [0x20 /* SPACE */, 0x9 /* \t */, 0xA /* \n */, 0xD /* \r */]) {
			}
			else {
				break;
			}
			current--;
		}
		return current;
	}

	backtrackToAttributeNameRangeFromTagInnerPosition(document: TextDocument, offset: number | null) : {start: number, end: number} | null {
		if (offset == null) {
			return null;
		}
		const text = document.getText();

		// ensure the offset is from tag inner position
		{
			var test: number | null = offset;
			while (true) {
				const character = text.charAt(test);
				if (character == "<") {
					return null;
				}
				if (character == ">") {
					break;
				}
				test++;
				if (test >= text.length) {
					return null;
				}
			}
		}
		
		var current: number | null = offset;
		{
			var test: number | null = offset;
			if (test > 0 && (text.charAt(test - 1) == "'" || text.charAt(test - 1) == "\"")) {
				test--;
				test = this.backtrackWhitespaceCharacter(document, test);
				if (test != null) {
					if (test > 0 && text.charAt(test - 1) == "=") {
						test--;
						test = this.backtrackWhitespaceCharacter(document, test);
						if (test != null) {
							current = test;
						}
					}
				}
			}
		}

		var start : number | null = null;
		const end = current;
		while (current > 0) {
			const code = text.charCodeAt(current - 1);
			if (this.isNameSubsequentCharacter(code)) {
				current--;
			}
			else {
				break;
			}
			if (this.isNameFirstCharacter(code)) {
				start = current;
			}
		}
		if (start == null) {
			return null;
		}
		return {start: start, end: end};
	}
	
	onElementCompletion(params: lsp.CompletionParams, document: TextDocument): lsp.CompletionItem[] {
		const inheritedClasses = this.typeCollection?.getInheritedClasses("Widget");
		if (inheritedClasses == null) {
			return [];
		}
		const completions: lsp.CompletionItem[] = [];
		for (const class_ of inheritedClasses) {
			completions.push(
				{
					label: class_.name,
					kind: lsp.CompletionItemKind.Class,
				}
			)
		}
		return completions;
	}

	getAttributeContext(params: lsp.CompletionParams, document: TextDocument): {type: Type, parentType: Type | null, attributeName: string | null} | null {
		const current = document.offsetAt(params.position);
		const text = document.getText();

		var elementStartOffset = this.backtrackToElementStart(document, current);
		const elementName = this.getTagNameByElementStartOffset(document, elementStartOffset);
		var type: Type | null = null;
		if (elementName != null) {
			type = this.typeCollection?.getType(elementName) ?? null;
		}
		if (type == null) {
			return null;
		}

		const parentElementStartOffset = this.backtrackToParentElementStart(document, current);
		const parentElementName = this.getTagNameByElementStartOffset(document, parentElementStartOffset)
		var parentType: Type | null = null;
		if (parentElementName != null) {
			parentType = this.typeCollection?.getType(parentElementName) ?? null;
		}

		const attributeNameRange = this.backtrackToAttributeNameRangeFromTagInnerPosition(document, current);
		const attributeName = attributeNameRange == null ? null : text.substring(attributeNameRange.start, attributeNameRange.end);
		return {type: type, parentType: parentType, attributeName: attributeName};
	}

	getAttributeNameCompletionProperties(params: lsp.CompletionParams, document: TextDocument): PropertyInfo[] {
		const context = this.getAttributeContext(params, document);
		if (context == null) {
			return [];
		}
		var completionProperties: PropertyInfo[];
		const findPropertyParams: FindPropertyParams = {parentType: context.parentType};
		if (context.attributeName == null) {
			// based on tag name
			completionProperties = context.type.getFollowingPropertiesByPath(null, findPropertyParams);
		}
		else {
			// based on tag name and current attribute name
			if (!context.attributeName.endsWith(".")) {
				return [];
			}
			else {
				completionProperties = context.type.getFollowingPropertiesByPath(context.attributeName, findPropertyParams);
			}
		}
		return completionProperties;
	}

	onAttributeNameCompletion(params: lsp.CompletionParams, document: TextDocument): lsp.CompletionItem[] {
		const completionProperties = this.getAttributeNameCompletionProperties(params, document);
		const completions: lsp.CompletionItem[] = [];
		for (const completionProperty of completionProperties) {
			if (completionProperty.name == null) {
				continue;
			}
			completions.push(
				{
					label: completionProperty.name,
					kind: lsp.CompletionItemKind.Field,
					detail: completionProperty.type?.name,
				},
			)
		}
		return completions;
	}

	getAttributeValueCompletionChoices(params: lsp.CompletionParams, document: TextDocument): string[] {
		const context = this.getAttributeContext(params, document);
		if (context == null) {
			return [];
		}
		const findPropertyParams: FindPropertyParams = {parentType: context.parentType};
		if (context.attributeName == null) {
			return [];
		}
		const type = context.type.getPropertyTypeByPath(context.attributeName, findPropertyParams);
		return type?.choices ?? [];
	}

	onAttributeValueCompletion(params: lsp.CompletionParams, document: TextDocument): lsp.CompletionItem[] {
		const completionChoices = this.getAttributeValueCompletionChoices(params, document);
		const completions: lsp.CompletionItem[] = [];
		for (const completionChoice of completionChoices) {
			completions.push(
				{
					label: completionChoice,
					kind: lsp.CompletionItemKind.Value,
				},
			)
		}
		return completions;
	}

	onCompletion(params: lsp.CompletionParams): lsp.CompletionItem[] {
		if (params.context === undefined) {
			return [];
		}
		switch (params.context.triggerKind) {
			case lsp.CompletionTriggerKind.Invoked:
				break;
			case lsp.CompletionTriggerKind.TriggerCharacter:
				const document = this.findOpenDocumentByUri(params.textDocument.uri);
				if (document != null) {
					if (params.context.triggerCharacter == "<") {
						return this.onElementCompletion(params, document);
					}
					else if (params.context.triggerCharacter == "." || params.context.triggerCharacter == " ") {
						return this.onAttributeNameCompletion(params, document);
					}
					else if (params.context.triggerCharacter == "\"" || params.context.triggerCharacter == "'") {
						return this.onAttributeValueCompletion(params, document);
					}
				}
				break;
			case lsp.CompletionTriggerKind.TriggerForIncompleteCompletions:
				break;
		}
		return [];
	}

	onCompletionResolve(item: lsp.CompletionItem): lsp.CompletionItem {
		return item;
	}
}

const server = new Server();