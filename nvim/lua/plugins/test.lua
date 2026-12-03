local function run(arg)
    return function() require("neotest").run.run(arg) end
end

return {
    {
        "nvim-neotest/neotest",
        dependencies = {
            "nvim-neotest/nvim-nio",
            "nvim-lua/plenary.nvim",
            "nvim-treesitter/nvim-treesitter",
            "nsidorenco/neotest-vstest",
            "marilari88/neotest-vitest",
            "rouge8/neotest-rust",
        },
        keys = {
            -- vitest
            { "<leader>twr", run({ extra_args = { "--watch" } }), desc = "Run Watch" },
            {
                "<leader>twf",
                function() require("neotest").run.run({ vim.fn.expand("%"), extra_args = { "--watch" } }) end,
                desc = "Run Watch File",
            },
            -- Any adapter (C#, Rust, ...)
            { "<leader>tcr", run(), desc = "Run nearest test" },
            { "<leader>tcf", function() require("neotest").run.run(vim.fn.expand("%")) end, desc = "Run test file" },
            { "<leader>tcd", run({ strategy = "dap" }), desc = "Debug nearest test" },
            { "<leader>tco", function() require("neotest").output.open({ enter = true }) end, desc = "Open test output" },
            { "<leader>tcs", function() require("neotest").summary.toggle() end, desc = "Toggle test summary" },
        },
        config = function()
            -- neotest parses files in a `nvim -u NONE` child that lacks nvim-treesitter's typescriptreact -> tsx mapping
            local subprocess = require("neotest.lib.subprocess")
            local init_subprocess = subprocess.init
            subprocess.init = function()
                init_subprocess()
                if subprocess.enabled() then
                    subprocess.request("nvim_exec_lua", "vim.treesitter.language.register('tsx', 'typescriptreact')", {})
                end
            end

            vim.g.neotest_vstest = {
                dap_settings = {
                    type = "coreclr",
                },
            }

            -- Without a solution, vstest falls back to the git root and scans every csproj in the monorepo
            local vstest = require("neotest-vstest")
            local vstest_root = vstest.root
            vstest.root = function(path)
                if require("neotest.lib").files.match_root_pattern("*.sln", "*.slnx")(path) then
                    return vstest_root(path)
                end
            end

            require("neotest").setup({
                adapters = {
                    require("neotest-vitest")({
                        is_test_file = function(file_path)
                            return file_path:match("%.test%.tsx?$")
                        end,
                        vitestCommand = function(path)
                            local root = vim.fs.root(path, "node_modules")
                            local binary = root and vim.fs.joinpath(root, "node_modules/.bin/vitest") or "vitest"
                            return binary .. " --mode local-backend"
                        end,
                    }),
                    require("neotest-vstest"),
                    -- Runs tests with cargo-nextest, which must be on PATH (e.g. the project devShell)
                    require("neotest-rust"),
                },
            })
        end,
    },
}
