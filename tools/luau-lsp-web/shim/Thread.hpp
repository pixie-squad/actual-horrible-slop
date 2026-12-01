#pragma once
// luau-lsp's Thread, for a build with no threads: the thread it would start never
// runs. Messages are handed to LanguageServer::handleMessage one at a time instead.

#include <functional>
#include <memory>
#include <system_error>
#include <pthread.h>

void* posixThreadFuncWrapper(void* arg);

class Thread
{
protected:
    pthread_t m_threadId{};

public:
    Thread() = default;
    Thread(Thread&& other) noexcept;
    Thread(const Thread&) = delete;
    Thread& operator=(Thread&& other) noexcept;
    ~Thread();

    template<typename Callable>
    explicit Thread(Callable&& func)
    {
        (void)func;
    }

    [[nodiscard]] bool joinable() const;
    void join();
};
