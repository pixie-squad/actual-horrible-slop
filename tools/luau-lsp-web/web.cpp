// luau-lsp as a module a page can load: no stdio, no threads. One JSON-RPC message in
// (nt_message), any number out (Module.onServerMessage), all on the caller's thread.
#include <emscripten.h>

#include <cstring>
#include <memory>
#include <optional>
#include <sstream>
#include <string>

#include "Flags.hpp"
#include "LSP/LanguageServer.hpp"
#include "LSP/Transport/Transport.hpp"
#include "Analyze/CliConfigurationParser.hpp"
#include "Luau/Common.h"
#include "Luau/ExperimentalFlags.h"

EM_JS_DEPS(nt_deps, "$UTF8ToString");

EM_JS(void, nt_out, (const char* text, int length), {
    Module.onServerMessage(UTF8ToString(text, length));
});

class WebTransport : public Transport
{
public:
    void send(const std::string& data) override
    {
        // "Content-Length: n\r\n\r\n" + body: only the body is of use here
        size_t at = data.find("\r\n\r\n");
        size_t from = at == std::string::npos ? 0 : at + 4;
        nt_out(data.data() + from, static_cast<int>(data.size() - from));
    }
    void read(char*, unsigned int) override {}
    bool readLine(std::string&) override
    {
        return false;
    }
};

static LSPClient* client = nullptr;
static LanguageServer* server = nullptr;

extern "C"
{
    // definitions: paths of definition files, one to a line, in load order.
    // settings: luau-lsp's settings as --settings takes them ({"luau-lsp.x": …}), or "".
    EMSCRIPTEN_KEEPALIVE int nt_start(const char* definitions, const char* settings)
    {
        if (server)
            return 1;

        Luau::assertHandler() = [](const char* expr, const char* file, int line, const char*) -> int
        {
            fprintf(stderr, "%s(%d): ASSERTION FAILED: %s\n", file, line, expr);
            return 1;
        };

        // As the command line does with no --flag given.
        for (Luau::FValue<bool>* flag = Luau::FValue<bool>::list; flag; flag = flag->next)
            if (strncmp(flag->name, "Luau", 4) == 0 && !Luau::isAnalysisFlagExperimental(flag->name))
                flag->value = true;
        std::unordered_map<std::string, std::string> none{};
        registerFastFlagsCLI(none);
        applyRequiredFlags();

        client = new LSPClient(std::make_unique<WebTransport>());

        // Unnamed definitions get these names there too, and load in this order.
        std::istringstream lines(definitions);
        std::string path;
        size_t n = 0;
        while (std::getline(lines, path))
        {
            if (path.empty())
                continue;
            client->definitionsFiles.emplace(n ? "@roblox" + std::to_string(n) : "@roblox", path);
            n++;
        }

        if (settings && *settings)
            client->globalConfig = dottedToClientConfiguration(settings);

        server = new LanguageServer(client, std::nullopt);
        return 0;
    }

    EMSCRIPTEN_KEEPALIVE void nt_message(const char* text)
    {
        if (!server)
            return;
        std::optional<id_type> id = std::nullopt;
        try
        {
            auto msg = json_rpc::parse(text);
            id = msg.id;
            if (msg.is_request() && msg.method == "shutdown")
            {
                client->sendResponse(*id, nullptr);
                return;
            }
            // Nothing runs while another message is handled, so there is nothing to cancel.
            if (msg.is_notification() && (msg.method == "exit" || msg.method == "$/cancelRequest"))
                return;
            server->handleMessage(msg);
        }
        catch (const json::exception& e)
        {
            client->sendError(id, JsonRpcException(lsp::ErrorCode::ParseError, e.what()));
        }
    }
}
