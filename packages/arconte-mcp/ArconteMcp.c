/*
 * ArconteMcp.exe: relevo MCP de ARCONTE.
 *
 * Los clientes (Claude Code, Codex, Antigravity) lo lanzan como servidor MCP por
 * stdio. Copia los bytes entre su entrada y salida y la sesion que ARCONTE tiene
 * abierta en 127.0.0.1, y nada mas: no interpreta el protocolo, no ejecuta
 * programas, no abre archivos y no admite argumentos ni destinos. Por eso puede
 * firmarse sin ofrecer un interprete a quien abuse de la firma (ADR 0014).
 *
 * El puerto y la llave del turno llegan en ARCONTE_MCP_PORT y ARCONTE_MCP_TOKEN.
 */
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <stdio.h>
#include <string.h>

enum {
    TOKEN_LENGTH = 43,
    GREETING_LIMIT = 1024,
    GREETING_TIMEOUT_MS = 10000,
    /* Margen para las respuestas pendientes cuando el cliente ya cerro su entrada. */
    DRAIN_TIMEOUT_MS = 30000,
    BUFFER_SIZE = 64 * 1024
};

static SOCKET session = INVALID_SOCKET;

static BOOL write_all(HANDLE target, const char *data, DWORD length)
{
    while (length > 0) {
        DWORD written = 0;
        if (!WriteFile(target, data, length, &written, NULL) || written == 0) return FALSE;
        data += written;
        length -= written;
    }
    return TRUE;
}

static BOOL send_all(const char *data, int length)
{
    while (length > 0) {
        const int sent = send(session, data, length, 0);
        if (sent <= 0) return FALSE;
        data += sent;
        length -= sent;
    }
    return TRUE;
}

/* El cliente decide que variables hereda el relevo: el idioma sale de Windows. */
static int fail(const char *spanish, const char *english)
{
    const char *message = PRIMARYLANGID(GetUserDefaultUILanguage()) == LANG_SPANISH ? spanish : english;
    write_all(GetStdHandle(STD_ERROR_HANDLE), message, (DWORD)strlen(message));
    return 1;
}

static BOOL read_port(USHORT *port)
{
    char text[8];
    ULONG value = 0;
    DWORD index;
    const DWORD length = GetEnvironmentVariableA("ARCONTE_MCP_PORT", text, sizeof text);
    if (length == 0 || length > 5) return FALSE;
    for (index = 0; index < length; index++) {
        if (text[index] < '0' || text[index] > '9') return FALSE;
        value = value * 10 + (ULONG)(text[index] - '0');
    }
    if (value == 0 || value > 65535) return FALSE;
    *port = (USHORT)value;
    return TRUE;
}

static BOOL read_token(char token[TOKEN_LENGTH + 1])
{
    int index;
    if (GetEnvironmentVariableA("ARCONTE_MCP_TOKEN", token, TOKEN_LENGTH + 1) != TOKEN_LENGTH) return FALSE;
    for (index = 0; index < TOKEN_LENGTH; index++) {
        const char c = token[index];
        if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_')) return FALSE;
    }
    return TRUE;
}

static BOOL set_receive_timeout(DWORD milliseconds)
{
    return setsockopt(session, SOL_SOCKET, SO_RCVTIMEO, (const char *)&milliseconds, sizeof milliseconds) == 0;
}

static BOOL open_session(USHORT port)
{
    struct sockaddr_in address;
    BOOL no_delay = TRUE;
    ZeroMemory(&address, sizeof address);
    address.sin_family = AF_INET;
    address.sin_port = htons(port);
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    session = WSASocketW(AF_INET, SOCK_STREAM, IPPROTO_TCP, NULL, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
    if (session == INVALID_SOCKET) return FALSE;
    setsockopt(session, IPPROTO_TCP, TCP_NODELAY, (const char *)&no_delay, sizeof no_delay);
    return connect(session, (const struct sockaddr *)&address, sizeof address) == 0;
}

/* Presenta la llave. ARCONTE responde 101 y, desde ahi, el canal es MCP en los dos sentidos. */
static BOOL greet(USHORT port, const char *token)
{
    static const char accepted[] = "HTTP/1.1 101 ";
    char request[256];
    char reply[GREETING_LIMIT + 1];
    int length = 0;
    BOOL sent;
    const int size = snprintf(request, sizeof request,
        "GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:%hu\r\nConnection: Upgrade\r\nUpgrade: arconte-mcp\r\n"
        "Authorization: Bearer %s\r\n\r\n", port, token);
    if (size <= 0 || size >= (int)sizeof request) return FALSE;
    sent = send_all(request, size);
    SecureZeroMemory(request, sizeof request);
    if (!sent || !set_receive_timeout(GREETING_TIMEOUT_MS)) return FALSE;
    while (length < GREETING_LIMIT) {
        const char *end;
        const int count = recv(session, reply + length, GREETING_LIMIT - length, 0);
        if (count <= 0) return FALSE;
        length += count;
        reply[length] = '\0';
        end = strstr(reply, "\r\n\r\n");
        if (end == NULL) continue;
        end += 4;
        return strncmp(reply, accepted, sizeof accepted - 1) == 0 && set_receive_timeout(0) &&
            write_all(GetStdHandle(STD_OUTPUT_HANDLE), end, (DWORD)(reply + length - end));
    }
    return FALSE;
}

static DWORD WINAPI forward_input(LPVOID unused)
{
    static char buffer[BUFFER_SIZE];
    const HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    DWORD count = 0;
    UNREFERENCED_PARAMETER(unused);
    while (ReadFile(input, buffer, sizeof buffer, &count, NULL) && count > 0) {
        if (!send_all(buffer, (int)count)) break;
    }
    shutdown(session, SD_SEND);
    Sleep(DRAIN_TIMEOUT_MS);
    ExitProcess(0);
}

int main(int argc, char **argv)
{
    static char buffer[BUFFER_SIZE];
    char token[TOKEN_LENGTH + 1];
    USHORT port = 0;
    WSADATA winsock;
    BOOL greeted;
    HANDLE thread;
    int count;
    UNREFERENCED_PARAMETER(argv);

    if (argc != 1) return fail("ArconteMcp no admite argumentos.\n", "ArconteMcp does not accept arguments.\n");
    if (!read_port(&port) || !read_token(token)) return fail("ArconteMcp necesita una sesion abierta por ARCONTE.\n", "ArconteMcp needs a session started by ARCONTE.\n");
    if (WSAStartup(MAKEWORD(2, 2), &winsock) != 0) return fail("ArconteMcp no pudo iniciar la red local.\n", "ArconteMcp could not start local networking.\n");
    greeted = open_session(port) && greet(port, token);
    SecureZeroMemory(token, sizeof token);
    if (!greeted) return fail("ARCONTE no acepto la sesion MCP.\n", "ARCONTE did not accept the MCP session.\n");

    thread = CreateThread(NULL, 0, forward_input, NULL, 0, NULL);
    if (thread == NULL) return fail("ArconteMcp no pudo leer la entrada.\n", "ArconteMcp could not read its input.\n");
    CloseHandle(thread);

    while ((count = recv(session, buffer, sizeof buffer, 0)) > 0) {
        if (!write_all(GetStdHandle(STD_OUTPUT_HANDLE), buffer, (DWORD)count)) break;
    }
    ExitProcess(count == 0 ? 0 : 1);
}
