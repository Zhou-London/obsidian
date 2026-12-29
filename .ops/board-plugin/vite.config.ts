import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const SHARED_PACKAGE_MAP: Record<string, string> = {
  react: "React",
  "react/jsx-runtime": "ReactJSXRuntime",
  "react/jsx-dev-runtime": "ReactJSXRuntime",
  "react-dom": "ReactDOM",
  "react-router-dom": "ReactRouterDOM",
  "@heroui/react": "HeroUI",
};

const HOST_MODULE_EXPORTS: Record<string, string[]> = {
  "@/components/AppShell": ["AppShell"],
  "@/pages/BoardPage": ["BoardPage"],
  "@/components/RichMarkdown": ["RichMarkdown"],
  "@/components/widgets/SketchWidget": ["SketchWidget"],
  "@/lib/api": ["api", "requestJson", "ApiError"],
  "@/lib/media": ["renderInkGroupToPngDataUrl", "renderSketchToPngDataUrl", "useIsDesktopBoard"],
  "@/lib/ws": ["useStudioSocket"],
  "@/lib/settings": ["useStudioSettings"],
  "@/lib/theme": ["useTheme"],
};

function openBoardHostBridge(): Plugin {
  const virtualPrefix = "\0ob-host:";
  return {
    name: "open-board-host-bridge",
    enforce: "pre",
    resolveId(source) {
      if (source in SHARED_PACKAGE_MAP) {
        return `${virtualPrefix}pkg:${source}`;
      }
      if (source in HOST_MODULE_EXPORTS) {
        return `${virtualPrefix}host:${source}`;
      }
      return null;
    },
    async load(id) {
      if (!id.startsWith(virtualPrefix)) return null;
      const rest = id.slice(virtualPrefix.length);

      if (rest.startsWith("pkg:")) {
        const specifier = rest.slice(4);
        const hostKey = SHARED_PACKAGE_MAP[specifier];
        const pkg = (await import(specifier)) as Record<string, unknown>;
        const def = pkg.default && typeof pkg.default === "object" ? (pkg.default as Record<string, unknown>) : {};
        const keys = Array.from(new Set([...Object.keys(pkg), ...Object.keys(def)])).filter(
          (k) => k !== "default" && k !== "__esModule" && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k),
        );
        const lines = [
          `const m = globalThis.__OPEN_BOARD_HOST__[${JSON.stringify(hostKey)}];`,
          `if (!m) throw new Error("Open Board host runtime missing: " + ${JSON.stringify(hostKey)});`,
          `export default m.default ?? m;`,
          ...keys.map(
            (k) => `export const ${k} = m[${JSON.stringify(k)}] ?? m.default?.[${JSON.stringify(k)}];`,
          ),
        ];
        return lines.join("\n");
      }

      if (rest.startsWith("host:")) {
        const specifier = rest.slice(5);
        const exportsList = HOST_MODULE_EXPORTS[specifier] ?? [];
        const lines = [
          `const h = globalThis.__OPEN_BOARD_HOST__?.host;`,
          `if (!h) throw new Error("Open Board host SDK not initialized");`,
          ...exportsList.map((k) => `export const ${k} = h[${JSON.stringify(k)}];`),
        ];
        return lines.join("\n");
      }

      return null;
    },
  };
}

function hoistResponsiveUtilitiesCss(css: string): string {
  const bpMap: Record<string, string> = {
    "30rem": "bp-xs",
    "40rem": "bp-sm",
    "48rem": "bp-md",
    "64rem": "bp-lg",
    "75rem": "bp-xl",
  };
  const utilHeader = "@layer utilities{";
  const utilStart = css.indexOf(utilHeader);
  if (utilStart < 0) return css;

  let depth = 1;
  let pos = utilStart + utilHeader.length;
  while (pos < css.length && depth > 0) {
    if (css[pos] === "{") depth += 1;
    else if (css[pos] === "}") depth -= 1;
    pos += 1;
  }
  const utilEnd = pos - 1;
  const body = css.slice(utilStart + utilHeader.length, utilEnd);

  const extracted: string[] = [];
  let outBody = "";
  let i = 0;
  const mediaRe = /@media\s*\(\s*min-width\s*:\s*(30rem|40rem|48rem|64rem|75rem)\s*\)\s*\{/g;
  while (i < body.length) {
    mediaRe.lastIndex = i;
    const match = mediaRe.exec(body);
    if (!match) {
      outBody += body.slice(i);
      break;
    }
    outBody += body.slice(i, match.index);
    let mDepth = 1;
    let j = match.index + match[0].length;
    while (j < body.length && mDepth > 0) {
      if (body[j] === "{") mDepth += 1;
      else if (body[j] === "}") mDepth -= 1;
      j += 1;
    }
    const block = body.slice(match.index, j);
    extracted.push(`@layer ${bpMap[match[1]]}{${block}}`);
    i = j;
  }

  if (extracted.length === 0) return css;
  return `${css.slice(0, utilStart + utilHeader.length)}${outBody}${css.slice(utilEnd)}${extracted.join("")}`;
}

function layerResponsiveUtilities(): Plugin {
  return {
    name: "layer-responsive-utilities",
    generateBundle(_opts, bundle) {
      for (const asset of Object.values(bundle)) {
        if (asset.type === "asset" && asset.fileName.endsWith(".css") && typeof asset.source === "string") {
          asset.source = hoistResponsiveUtilitiesCss(asset.source);
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [openBoardHostBridge(), layerResponsiveUtilities(), react(), tailwindcss()],
  resolve: {
    alias: {
      "@vault-study": path.resolve(__dirname, "./src"),
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    outDir: "dist/web",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(__dirname, "src/web/index.tsx"),
      formats: ["es"],
      fileName: () => "web.js",
    },
    rollupOptions: {
      output: {
        assetFileNames: (assetInfo) => {
          if (assetInfo.name && assetInfo.name.endsWith(".css")) {
            return "web.css";
          }
          return "assets/[name]-[hash][extname]";
        },
      },
    },
  },
});
