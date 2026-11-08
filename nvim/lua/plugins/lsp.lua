return {
    {
        "neovim/nvim-lspconfig",
        dependencies = {
            "williamboman/mason.nvim",
            "williamboman/mason-lspconfig.nvim",
            "hrsh7th/cmp-nvim-lsp",
        },
        config = function()
            local capabilities = require("cmp_nvim_lsp").default_capabilities()
            capabilities.textDocument.foldingRange = {
                dynamicRegistration = false,
                lineFoldingOnly = true,
            }

            -- applies to every server, including ones mason-lspconfig auto-enables
            vim.lsp.config("*", { capabilities = capabilities })

            require("mason-lspconfig").setup({
                automatic_enable = {
                    exclude = {
                        "lua_ls",
                        -- conform runs oxfmt only in projects that configure it
                        "oxfmt",
                        "roslyn_ls",
                        "rust_analyzer",
                    },
                },
            })

            vim.lsp.config("rust_analyzer", {
                settings = {
                    ["rust-analyzer"] = {
                        cargo = {
                            allFeatures = true,
                        },
                    },
                },
            })

            -- per-project settings kept here instead of config files in the repos
            local function is_beamng_earth(client)
                local root = client.root_dir or (client.workspace_folders and client.workspace_folders[1].name)
                return root ~= nil and vim.uv.fs_stat(root .. "/native/earthfast/Cargo.toml") ~= nil, root
            end
            local function extend_settings(client, extra)
                -- client.settings is what nvim answers workspace/configuration with
                client.settings = vim.tbl_deep_extend("force", client.settings or {}, extra)
                client:notify("workspace/didChangeConfiguration", { settings = client.settings })
            end

            vim.lsp.config("lua_ls", {
                cmd = { "lua-language-server" },
                settings = {
                    Lua = {
                        diagnostics = {
                            globals = { "vim" },
                        },
                    },
                },
                on_init = function(client)
                    if not is_beamng_earth(client) then
                        return
                    end
                    -- BeamNG runs LuaJIT and injects engine globals lua_ls can't see
                    extend_settings(client, {
                        Lua = {
                            runtime = { version = "LuaJIT" },
                            workspace = {
                                checkThirdParty = false,
                                ignoreDir = { ".jj", ".git", ".venv", "local_models", "cache", "native" },
                            },
                            diagnostics = {
                                globals = {
                                    "vim", "MP", "Util", "setExtensionUnloadMode", "core_multiSpawn",
                                    "core_trafficSignals", "core_terrain", "core_paths", "freeroam_freeroam",
                                    "gameplay_walk", "beamngEarth_map3d", "CloudLayer", "quatFromEuler",
                                    "createScreenshot2", "castRay", "Point3F", "BNGWebWSServer", "ffi", "lpack",
                                    "serialize", "jsonEncodePretty", "PROBE_STEP", "PROBE_POS", "PROBE_FROM",
                                    "PROBE_COUNT", "PROBE_N", "PROBE_COLL", "PROBE_NAME", "PROBE_SHAPE",
                                    "REBASE_DX", "REBASE_DY",
                                },
                                disable = {
                                    "need-check-nil", "undefined-field", "redundant-parameter",
                                    "duplicate-set-field", "inject-field",
                                },
                            },
                        },
                    })
                end,
            })

            vim.lsp.config("pyright", {
                on_init = function(client)
                    local yes, root = is_beamng_earth(client)
                    if not yes then
                        return
                    end
                    -- server/ modules import each other by bare name (import mapcells)
                    extend_settings(client, {
                        python = {
                            pythonPath = root .. "/.venv/bin/python",
                            analysis = {
                                extraPaths = { root .. "/server", root .. "/server/tests", root .. "/tools" },
                                typeCheckingMode = "basic",
                                diagnosticSeverityOverrides = { reportMissingModuleSource = "none" },
                            },
                        },
                    })
                end,
            })

            -- installed through home-manager rather than mason
            vim.lsp.config("nixd", {
                settings = {
                    nixd = {
                        formatting = { command = { "nixfmt" } },
                    },
                },
            })

            vim.lsp.enable({ "rust_analyzer", "lua_ls", "nixd", "pyright" })
        end,
    },
    { "williamboman/mason.nvim", opts = {} },
    "williamboman/mason-lspconfig.nvim",
    {
        "seblyng/roslyn.nvim",
        config = function()
            -- nixpkgs roslyn-ls doesn't support --daemon-mode, so override the default cmd
            vim.lsp.config("roslyn", {
                -- razor buffers are slow through roslyn-ls; keep it to plain C#
                filetypes = { "cs" },
                cmd = {
                    "Microsoft.CodeAnalysis.LanguageServer",
                    "--logLevel",
                    "Information",
                    "--extensionLogDirectory=" .. vim.fs.dirname(vim.lsp.log.get_filename()),
                    "--sourceGeneratorExecutionPreference",
                    "Balanced",
                    "--stdio",
                    "--clientProcessId",
                    tostring(vim.uv.os_getpid()),
                },
            })
            require("roslyn").setup({})
        end,
    },
    -- VS Code-style peek popup (gp / gR, set in LspAttach)
    { "dnlhc/glance.nvim", cmd = "Glance", opts = {} },
    -- live preview for <space>rn; loaded on LspAttach so the command preview
    -- works the first time (a lazy cmd stub wouldn't preview)
    { "smjonas/inc-rename.nvim", event = "LspAttach", opts = {} },
    {
        "folke/lazydev.nvim",
        ft = "lua", -- only load on lua files
        opts = {
            library = {
                -- Load luvit types when the `vim.uv` word is found
                { path = "${3rd}/luv/library", words = { "vim%.uv" } },
            },
        },
    },

    -- completion
    "SirVer/ultisnips",
    "honza/vim-snippets",
    "hrsh7th/cmp-nvim-lsp",
    "hrsh7th/cmp-path",
    "hrsh7th/cmp-cmdline",
    "quangnguyen30192/cmp-nvim-ultisnips",
    "onsails/lspkind.nvim",
    {
        "hrsh7th/nvim-cmp",
        config = function()
            local cmp = require("cmp")
            local lspkind = require("lspkind")

            cmp.setup({
                snippet = {
                    expand = function(args)
                        vim.fn["UltiSnips#Anon"](args.body)
                    end,
                },
                window = {
                    completion = cmp.config.window.bordered(),
                    documentation = cmp.config.window.bordered(),
                },
                mapping = cmp.mapping.preset.insert({
                    ["<C-b>"] = cmp.mapping.scroll_docs(-4),
                    ["<C-f>"] = cmp.mapping.scroll_docs(4),
                    ["<C-n>"] = cmp.mapping.select_next_item(),
                    ["<C-p>"] = cmp.mapping.select_prev_item(),
                    ["<C-Space>"] = cmp.mapping.complete(),
                    ["<C-e>"] = cmp.mapping.abort(),
                    ["<CR>"] = cmp.mapping.confirm({ select = true }),
                }),
                sources = cmp.config.sources({
                    { name = "nvim_lsp" },
                    { name = "ultisnips" },
                }, {
                    { name = "path" },
                }),
                formatting = {
                    format = lspkind.cmp_format({ mode = "symbol_text", maxwidth = 50 }),
                },
            })

            cmp.setup.cmdline(":", {
                mapping = cmp.mapping.preset.cmdline(),
                sources = cmp.config.sources({
                    { name = "path" },
                }, {
                    { name = "cmdline" },
                }),
            })
        end,
    },
}
