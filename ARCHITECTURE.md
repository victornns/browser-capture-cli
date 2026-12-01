# Browser Capture CLI - Arquitetura

## Visão Geral

CLI de automação de browser para crawling e screenshots usando TypeScript e Puppeteer.

## Estrutura do Projeto

```
browser-capture-cli/
├── src/
│   ├── cli/              # Comandos CLI
│   ├── core/             # Lógica de negócio
│   ├── config/           # Configurações
│   ├── types/            # Definições TypeScript
│   └── utils/            # Funções utilitárias
├── test/                 # Testes (Vitest)
│   ├── url.test.ts       # Unitários dos utilitários de URL
│   └── smoke/            # Smoke test com Chromium real + servidor HTTP local
├── output/               # Outputs gerados
│   └── screenshots/
└── data/                 # Arquivos de dados
    └── urls.txt
```

## Módulos Principais

### CLI (`src/cli/`)
- Parseia argumentos de linha de comando
- Orquestra funcionalidades core
- Arquivos: `crawl.ts`, `capture.ts`

### Core (`src/core/`)
- Lógica de negócio independente do CLI
- Gerencia browser, páginas, crawling e screenshots
- Arquivos: `browser.ts`, `page-setup.ts`, `crawler.ts`, `screenshot.ts`, `url-source.ts`

### Config (`src/config/`)
- Configurações centralizadas
- Sites, viewports, valores padrão

### Utils (`src/utils/`)
- Operações reutilizáveis
- File system, URLs, logging, cleanup

## Fluxo de Dados

1. **Crawl**: Input → Config → Browser → Extrair Links → Salvar URLs
2. **Capture**: Input → URLs → Browser → Screenshot por URL/Viewport → Salvar

## Segurança do Chromium

O Chromium é iniciado com sandbox, web security e isolamento de sites ativos (padrões do Chrome).
Não adicione flags como `--no-sandbox`, `--disable-web-security` ou
`--disable-features=IsolateOrigins,site-per-process`. O smoke test verifica a ausência delas.

## Princípios de Design

- **Separação clara**: CLI, Core, Utils isolados
- **Type-safe**: TypeScript estrito
- **Modular**: Uma responsabilidade por módulo
- **Explícito**: Sem valores mágicos

## Extensões

### Adicionar comando
1. Criar arquivo em `src/cli/`
2. Implementar lógica em `src/core/`
3. Atualizar `src/index.ts`

### Adicionar site
Editar `src/config/sites.ts`

### Adicionar viewport
Editar `src/config/viewports.ts`

## Dependências

- **Runtime**: Node.js 24 LTS
- **Produção**: puppeteer
- **Dev**: typescript, eslint (flat config) + typescript-eslint, prettier, tsx, vitest

## Scripts

```bash
npm run dev           # Build em modo watch
npm run build         # Build de produção (tsconfig.build.json → dist/)
npm run typecheck     # tsc --noEmit (src + test)
npm run lint          # ESLint
npm run format        # Prettier (write)
npm run format:check  # Prettier (check)
npm test              # Vitest
```
