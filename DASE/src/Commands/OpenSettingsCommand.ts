import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";

/**
 * DASE settings screen — a dedicated WebviewPanel, in the same family style as the Tootega
 * SSH / MDB MCP configuration screens (a status-bar entry opens a styled editor tab), instead
 * of VS Code's raw settings grid filtered by @ext:.
 *
 * Single source of truth: the field catalog (type, default, description) is read straight from
 * this extension's own package.json contributes.configuration at runtime. Nothing here
 * redeclares a setting — add a setting to the manifest and it shows up in the section it is
 * assigned to below (unassigned keys fall into "Advanced", so a new setting is never dropped).
 */
type TFieldType = "boolean" | "number" | "string" | "enum";

interface IField
{
    key: string;        // full id, e.g. "dase.agentBridge.enabled"
    short: string;      // key without the "dase." prefix
    type: TFieldType;
    label: string;
    description: string;
    default: unknown;
    enum?: string[];
    enumLabels?: string[];
    min?: number;
    max?: number;
}

interface ISection
{
    id: string;
    title: string;
    subtitle: string;
    icon: string;
    keys: string[];     // full keys, in display order
}

// Section layout. Keys are the short form (without "dase."). Any manifest key not listed here
// falls into "advanced" automatically, so a newly added setting is never silently dropped.
const SECTIONS: { id: string; icon: string; title: string; subtitle: string; keys: string[] }[] = [
    {
        id: "agentBridge",
        icon: "bridge",
        title: "Agent bridge",
        subtitle: "Loopback endpoint that lets external agents read and edit the active model.",
        keys: ["agentBridge.enabled", "agentBridge.port"],
    },
    {
        id: "editor",
        icon: "editor",
        title: "Editor",
        subtitle: "How DASE behaves in the editor.",
        keys: ["protectGeneratedFiles"],
    },
    {
        id: "advanced",
        icon: "gear",
        title: "Advanced",
        subtitle: "Anything else.",
        keys: [],
    },
];

export class XOpenSettingsCommand
{
    private static _Current: XOpenSettingsCommand | undefined;

    static get CommandID(): string
    {
        return "Dase.OpenSettings";
    }

    static Register(pContext: vscode.ExtensionContext): XOpenSettingsCommand
    {
        const command = new XOpenSettingsCommand(pContext);
        const disposable = vscode.commands.registerCommand(
            XOpenSettingsCommand.CommandID,
            () => command.Execute()
        );
        pContext.subscriptions.push(disposable);

        // Status-bar entry, in the same family style as the Tootega MCP extensions (SSH/MDB):
        // a gear item that opens this screen.
        const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
        status.text = "$(gear) DASE";
        status.tooltip = "DASE settings";
        status.command = XOpenSettingsCommand.CommandID;
        status.show();
        pContext.subscriptions.push(status);

        return command;
    }

    private _Panel: vscode.WebviewPanel | undefined;
    private readonly _Disposables: vscode.Disposable[] = [];

    constructor(private readonly _Context: vscode.ExtensionContext)
    {
    }

    Execute(): void
    {
        if (this._Panel)
        {
            this._Panel.reveal();
            return;
        }

        const mediaPath = path.join(this._Context.extensionPath, "media");
        const panel = vscode.window.createWebviewPanel(
            "dase.settings",
            "DASE — Settings",
            vscode.ViewColumn.Active,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [vscode.Uri.file(mediaPath)],
            }
        );
        this._Panel = panel;
        panel.iconPath = vscode.Uri.file(path.join(mediaPath, "icon.png"));
        panel.webview.html = this.GetWebviewContent(panel.webview, mediaPath);

        this._Disposables.push(
            panel.webview.onDidReceiveMessage((pMessage) => this.Receive(pMessage)),
            vscode.workspace.onDidChangeConfiguration((pEvent) =>
            {
                if (pEvent.affectsConfiguration("dase"))
                {
                    void panel.webview.postMessage({ type: "values", values: this.Values() });
                }
            })
        );

        panel.onDidDispose(() => this.Dispose());
    }

    private Config(): vscode.WorkspaceConfiguration
    {
        return vscode.workspace.getConfiguration("dase");
    }

    /** Builds the field catalog from package.json contributes.configuration. */
    private Catalog(): { sections: ISection[]; fields: IField[] }
    {
        const pkg = JSON.parse(fs.readFileSync(path.join(this._Context.extensionPath, "package.json"), "utf8"));
        const cfg = pkg?.contributes?.configuration;
        const props: Record<string, any> = Array.isArray(cfg)
            ? Object.assign({}, ...cfg.map((c: any) => c.properties || {}))
            : (cfg?.properties ?? {});

        const fieldFor = (fullKey: string): IField | undefined =>
        {
            const def = props[fullKey];
            if (!def)
            {
                return undefined;
            }
            const short = fullKey.replace(/^dase\./, "");
            const label = short
                .split(".")
                .map((part) =>
                    part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())
                )
                .join(": ");

            let type: TFieldType;
            if (def.enum)
            {
                type = "enum";
            }
            else if (def.type === "boolean")
            {
                type = "boolean";
            }
            else if (def.type === "number")
            {
                type = "number";
            }
            else
            {
                type = "string";
            }

            return {
                key: fullKey,
                short,
                type,
                label,
                description: def.markdownDescription ?? def.description ?? "",
                default: def.default,
                enum: def.enum,
                enumLabels: Array.isArray(def.enumDescriptions) ? def.enumDescriptions : undefined,
                min: typeof def.minimum === "number" ? def.minimum : undefined,
                max: typeof def.maximum === "number" ? def.maximum : undefined,
            };
        };

        const fields: IField[] = [];
        const assigned = new Set<string>();
        const sections: ISection[] = [];

        // Build every section provisionally (Advanced too), so unassigned keys have a home.
        for (const s of SECTIONS)
        {
            const list: string[] = [];
            for (const shortKey of s.keys)
            {
                const f = fieldFor("dase." + shortKey);
                if (f)
                {
                    fields.push(f);
                    list.push(f.key);
                    assigned.add(f.key);
                }
            }
            sections.push({ id: s.id, icon: s.icon, title: s.title, subtitle: s.subtitle, keys: list });
        }

        // Any manifest setting not placed above → append to Advanced so nothing is lost.
        const adv = sections.find((s) => s.id === "advanced");
        for (const fullKey of Object.keys(props))
        {
            if (assigned.has(fullKey))
            {
                continue;
            }
            const f = fieldFor(fullKey);
            if (!f)
            {
                continue;
            }
            fields.push(f);
            if (adv)
            {
                adv.keys.push(f.key);
            }
        }

        // Drop any section that ended up empty (including Advanced when every setting fit above).
        return { sections: sections.filter((s) => s.keys.length > 0), fields };
    }

    private Values(): Record<string, unknown>
    {
        const { fields } = this.Catalog();
        const cfg = this.Config();
        const out: Record<string, unknown> = {};
        for (const f of fields)
        {
            out[f.key] = cfg.get(f.short);
        }
        return out;
    }

    private async Receive(pMessage: any): Promise<void>
    {
        if (!pMessage || typeof pMessage.type !== "string" || !this._Panel)
        {
            return;
        }
        if (pMessage.type === "ready")
        {
            const { sections, fields } = this.Catalog();
            await this._Panel.webview.postMessage({
                type: "init",
                sections,
                fields,
                values: this.Values(),
            });
            return;
        }
        if (pMessage.type === "set")
        {
            const target = pMessage.scope === "workspace"
                ? vscode.ConfigurationTarget.Workspace
                : vscode.ConfigurationTarget.Global;
            const short = String(pMessage.key).replace(/^dase\./, "");
            try
            {
                await this.Config().update(short, pMessage.value, target);
            }
            catch (error: any)
            {
                void vscode.window.showErrorMessage("DASE: " + (error?.message ? error.message : String(error)));
            }
            return;
        }
    }

    private GetWebviewContent(pWebview: vscode.Webview, pMediaPath: string): string
    {
        const cssUri = pWebview.asWebviewUri(vscode.Uri.file(path.join(pMediaPath, "Settings.css")));
        const jsUri = pWebview.asWebviewUri(vscode.Uri.file(path.join(pMediaPath, "Settings.js")));

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${pWebview.cspSource} 'unsafe-inline'; script-src ${pWebview.cspSource} 'unsafe-inline'; img-src ${pWebview.cspSource} data:;">
    <link rel="stylesheet" href="${cssUri}">
    <title>DASE Settings</title>
</head>
<body>
    <div id="app"></div>
    <script src="${jsUri}"></script>
</body>
</html>`;
    }

    private Dispose(): void
    {
        this._Panel = undefined;
        while (this._Disposables.length)
        {
            this._Disposables.pop()?.dispose();
        }
    }
}

module.exports = { XOpenSettingsCommand };
