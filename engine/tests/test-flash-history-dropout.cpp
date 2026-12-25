// Self-check for flash-lm-train --history-dropout (flash_train_history_dropout in
// train/flash-lm-train-run.h): what a music step hands the window. Host only, no GPU, no
// model files. From engine\build\test-standalone in a VS x64 prompt:
//   cl /std:c++17 /EHsc /O2 /utf-8 /I..\..\src /I..\..\src\train /I..\..\ggml\include /I..\..\vendor\yyjson /I..
//      ..\..\tests\test-flash-history-dropout.cpp ..\ggml\src\Release\ggml.lib ..\ggml\src\Release\ggml-base.lib
//      ..\Release\yyjson.lib
#ifdef _WIN32
#    define NOMINMAX  // as the engine build sets them
#    define WIN32_LEAN_AND_MEAN
#endif
#include "flash-lm-train-run.h"

#include <cstdio>

static int g_fail = 0;
#define CHECK(c, ...) do { if (!(c)) { g_fail++; fprintf(stderr, "FAIL %s:%d: ", __FILE__, __LINE__); fprintf(stderr, __VA_ARGS__); fprintf(stderr, "\n"); } } while (0)

// The song's own music ids are below `random_first`, the ids drawn at or above it, so every
// replaced input shows.
static const int prefix_id = 7, song_first = 100, random_first = 1000, random_count = 5000;

int main() {
    const int            n_pre = 50, M = 4000;
    std::vector<int32_t> song(n_pre, prefix_id);
    for (int i = 0; i < M; i++) {
        song.push_back(song_first + i % 800);
    }
    const std::vector<int32_t> before = song;

    for (const int W : { 512, 256, 30, 26, 25, 10, 2 }) {
        for (const double p : { 0.001, 0.01, 0.1, 0.25, 0.5, 0.75, 0.95, 0.999 }) {
            const int steps = 10000;
            double    share = 0, want_share = 0;
            int       lo_len = W, hi_len = 0, touched = 0, moved = 0;
            for (int step = 0; step < steps; step++) {
                const int o = step % 4 ? step % (M - W + 1) : 0;  // offset 0 often: its first input is the prefix's
                const int P = n_pre - 1 + o, lo = o == 0;
                int       covered = -1, again = -1;
                const uint64_t             h   = flash_train_hash(1, 5, (uint64_t) step);
                const std::vector<int32_t> in  = flash_train_history_dropout(song.data() + P, W, lo, p, random_first, random_count, h, &covered);
                const std::vector<int32_t> in2 = flash_train_history_dropout(song.data() + P, W, lo, p, random_first, random_count, h, &again);
                CHECK((int) in.size() == W && in == in2 && covered == again, "W %d p %g step %d: not reproducible", W, p, step);
                CHECK(!lo || in[0] == prefix_id, "W %d p %g step %d: the prefix token was replaced", W, p, step);
                // A span is 25 to 200 tokens, or the whole of a shorter window.
                const int room = W - lo, shortest = std::min(25, room);
                int       n = 0, run = 0;
                for (int i = 0; i <= W; i++) {
                    const bool drawn = i < W && in[i] >= random_first;
                    if (i < W) {
                        CHECK(drawn ? in[i] < random_first + random_count : in[i] == song[P + i],
                              "W %d p %g step %d: input %d is %d", W, p, step, i, in[i]);
                    }
                    if (drawn) {
                        n++;
                        run++;
                    } else if (run) {
                        CHECK(run >= shortest && run <= 200, "W %d p %g step %d: %d replaced in a row", W, p, step, run);
                        lo_len = std::min(lo_len, run);
                        hi_len = std::max(hi_len, run);
                        run = 0;
                    }
                }
                CHECK(n == covered, "W %d p %g step %d: %d replaced, reported %d", W, p, step, n, covered);
                // Exact from one span up, but for the clean token between spans; below it, on average.
                const double want = p * room;
                const int    most = room * 25 / 26;
                CHECK(want < shortest ? covered == 0 || covered == shortest : covered == std::min((int) std::lround(want), most),
                      "W %d p %g step %d: covered %d of %d", W, p, step, covered, room);
                want_share += (want < shortest ? want : std::min(want, (double) most)) / room;
                touched += covered > 0;
                moved += in != std::vector<int32_t>(song.begin() + P, song.begin() + P + W);
                share += (double) covered / room;
            }
            share /= steps;
            want_share /= steps;
            CHECK(touched == moved, "W %d p %g: %d windows changed, %d reported", W, p, moved, touched);
            CHECK(std::fabs(share - want_share) < 0.02, "W %d p %g: mean share %.4f, want %.4f", W, p, share, want_share);
            CHECK(p > 0.95 || std::fabs(share - p) < 0.025, "W %d p %g: mean share %.4f", W, p, share);
            printf("window %3d p %.3f: mean share %.4f", W, p, share);
            printf(hi_len ? ", spans %d to %d\n" : ", no span\n", lo_len, hi_len);
        }
    }
    // The labels are read from the song itself, one token on from the inputs.
    CHECK(song == before, "the song's tokens, and so the targets, changed");
    printf(g_fail ? "%d FAILED\n" : "PASS: targets unchanged, every kept input is the song's\n", g_fail);
    return g_fail != 0;
}
