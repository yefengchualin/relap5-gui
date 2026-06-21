import type { Monaco } from "@monaco-editor/react";

export function configureRelapLanguage(monaco: Monaco) {
  if (monaco.languages.getLanguages().some((language) => language.id === "relap5")) return;
  monaco.languages.register({ id: "relap5" });
  monaco.languages.setMonarchTokensProvider("relap5", {
    tokenizer: {
      root: [
        [/^\s*\*.*/, "comment"],
        [/^\s*=.*/, "string"],
        [/^\s*(\d+)/, "card-number"],
        [/\b(new|restart|transnt|stdy-st|inp-chk|pipe|branch|snglvol|tmdpvol|sngljun|tmdpjun|valve|pump)\b/i, "type"],
        [/\b(p|voidg|voidf|mflowj|tempf|tempg|time|timeof|null|and|or|xor|ge|le|gt|lt|eq)\b/i, "variable"],
        [/\b\d{6,}\b/, "control-id"],
        [/\b[A-Za-z][A-Za-z0-9_-]*\b/, "control-name"],
        [/[-+]?(?:(?:\d+\.\d*)|(?:\.\d+))(?:[EeDd][-+]?\d+|[-+]\d+)?\b/, "float-number"],
        [/[-+]?\d+[EeDd][-+]?\d+\b/, "float-number"],
        [/\b\d+\b/, "integer-number"]
      ]
    }
  });
  monaco.editor.defineTheme("relap5-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "75808a" },
      { token: "card-number", foreground: "0f62fe", fontStyle: "bold" },
      { token: "type", foreground: "198038" },
      { token: "variable", foreground: "8a3ffc", fontStyle: "bold" },
      { token: "control-name", foreground: "935b00" },
      { token: "control-id", foreground: "8f2fb8", fontStyle: "bold" },
      { token: "float-number", foreground: "c2410c" },
      { token: "integer-number", foreground: "0f766e" }
    ],
    colors: {
      "editorLineNumber.foreground": "#8d99a6",
      "editor.selectionBackground": "#cfe1ff"
    }
  });
}
