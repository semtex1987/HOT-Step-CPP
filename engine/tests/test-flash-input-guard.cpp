// flash-contract.h: the lyric/caption marks upstream strips (acemusic/lm/contract.py) and the
// music-stage guard (guarded_music: stuck runs and phrase loops), against a scripted sampler; and
// sampler.h's score guidance (flash_guide). No models.
#include "../src/flash/flash-contract.h"
#include "../src/flash/sampler.h"

#include <cstdio>
#include <functional>

static int failures = 0;

static void check(const char * name, bool ok) {
    printf("%s: %s\n", name, ok ? "PASS" : "FAIL");
    if (!ok) ++failures;
}

struct Cancelled {};

// A scripted music stage: run r emits runs[r], then ends by itself (a stop token or the limit), or
// is cancelled once its tokens are pushed when `cancel_after` names it.
struct Script {
    std::vector<std::vector<int>> runs;
    int cancel_after = -1;
    std::vector<uint64_t> seeds;
    std::vector<int> windows;
    std::vector<std::vector<int>> resumes;

    void operator()(uint64_t seed, int window, std::vector<int> resume, const std::function<bool(int)> & push) {
        const auto & run = runs.at(seeds.size());
        seeds.push_back(seed);
        windows.push_back(window);
        resumes.push_back(resume);
        for (int id : run) {
            if (!push(id)) break;
        }
        if ((int) seeds.size() - 1 == cancel_after) throw Cancelled{};
    }
};

static std::vector<int> repeat(int id, int n) { return std::vector<int>(n, id); }

// `n` ids that never repeat a pair, from `first` on.
static std::vector<int> fresh(int first, int n) {
    std::vector<int> ids(n);
    for (int i = 0; i < n; ++i) ids[i] = first + i;
    return ids;
}

// A phrase of `period` ids from `first` on, over and over for `n` ids.
static std::vector<int> phrase(int first, int period, int n) {
    std::vector<int> ids(n);
    for (int i = 0; i < n; ++i) ids[i] = first + i % period;
    return ids;
}

static std::vector<int> join(std::vector<int> a, const std::vector<int> & b) {
    a.insert(a.end(), b.begin(), b.end());
    return a;
}

int main() {
    using flash::chat_prompt;
    using flash::instrumental;

    // Input hygiene.
    check("BOM-only lyric is instrumental", instrumental("\xEF\xBB\xBF"));
    check("zero-width-only lyric is instrumental", instrumental("\xE2\x80\x8B\n\xE2\x80\x8C \xE2\x80\x8D\r\n"));
    check("BiDi marks around a tag", instrumental("\xE2\x81\xA6[Verse]\xE2\x81\xA9\n\xD8\x9C[Chorus]\xE2\x80\xAE"));
    check("NBSP around a zero-width space", instrumental("\xC2\xA0\xE2\x80\x8B\xC2\xA0\n\xE3\x80\x80[Intro]\xE2\x80\xAF"));
    // CR alone, U+2028 and U+0085 break lines, as Python's splitlines: the marks are at line ends.
    check("marked tags split by CR", instrumental("[Verse]\xE2\x80\x8B\r\xE2\x80\x8B[Chorus]"));
    check("marked tags split by U+2028 and U+0085",
          instrumental("[A]\xE2\x80\x8F\xE2\x80\xA8\xE2\x80\x8F[B]\xC2\x85\xE2\x80\x8B[C]"));
    check("words are still lyrics", !instrumental("\xE2\x80\x8B\xC2\xA0la la la"));
    check("a mark inside a line is kept", !instrumental("[Verse]\xE2\x80\x8B[Chorus]"));
    check("an unclosed tag is lyrics", !instrumental("[Verse"));
    const std::string prompt = chat_prompt("\xEF\xBB\xBF\xC2\xA0Warm piano\xE3\x80\x80", "\xEF\xBB\xBF\xE2\x80\x8F", true);
    check("BOM lyric prompts as instrumental", prompt.find("# Lyric\n[Instrumental]\n") != std::string::npos);
    check("caption BOM and Unicode spaces are stripped", prompt.find("# Caption\nWarm piano\n") != std::string::npos);
    check("CR-split marked tags prompt as instrumental",
          chat_prompt("Calm", "[Verse]\xE2\x80\x8B\r\xE2\x80\x8B[Chorus]", true).find("# Lyric\n[Instrumental]\n") !=
              std::string::npos);
    check("lyric lines: BOM gone, Unicode spaces trimmed, CR and CRLF break",
          chat_prompt("Calm", "\xEF\xBB\xBFHello\xC2\xA0\r\nthere\rnow\n", true).find("# Lyric\nHello\nthere\nnow\n\n\n") !=
              std::string::npos);

    check("limit with a penalty", flash::repeat_limit(1.2, 50) == 16);
    check("limit without a penalty", flash::repeat_limit(1.0, 50) == 250 && flash::repeat_limit(1.2, 0) == 250);

    std::vector<std::string> warnings;
    const auto warn = [&](const std::string & line) { warnings.push_back(line); };

    // A run that ends by itself, and one a different id follows, are music.
    {
        Script script{ { join(join({ 1 }, repeat(2, 15)), { 3, 3 }) } };
        std::vector<int> released;
        warnings.clear();
        const auto kept = flash::guarded_music(16, 50, 10, script, [&](int id) { released.push_back(id); }, warn);
        const auto want = join(join({ 1 }, repeat(2, 15)), { 3, 3 });
        check("runs under the limit are kept", kept == want && released == want && script.seeds.size() == 1 &&
                                                   warnings.empty());
    }

    // A run reaching the limit is dropped and the stage goes on from the last id before it.
    {
        Script script{ { join({ 1, 2, 3 }, repeat(7, 40)), { 4, 5, 5 } } };
        std::vector<int> released;
        bool held_reached_consumer = false;
        warnings.clear();
        const auto kept = flash::guarded_music(16, 50, 10, script, [&](int id) {
            released.push_back(id);
            if (id == 7) held_reached_consumer = true;
        }, warn);
        check("trip: the run never reaches the consumer", !held_reached_consumer);
        check("trip: kept is what was released", kept == released && kept == std::vector<int>({ 1, 2, 3, 4, 5, 5 }));
        check("trip: resumes from the ids before the run", script.resumes.size() == 2 && script.resumes[0].empty() &&
                                                         script.resumes[1] == std::vector<int>({ 1, 2, 3 }));
        check("trip: next seed, same window", script.seeds == std::vector<uint64_t>({ 10, 11 }) &&
                                                  script.windows == std::vector<int>({ 50, 50 }));
        check("trip: one warning", warnings.size() == 1 &&
                                       warnings[0].find("token 7 16 times in a row after 3 music tokens") != std::string::npos);
    }

    // Three recoveries are allowed; the fourth trip fails the song.
    {
        Script script{ { repeat(9, 16), repeat(9, 16), repeat(9, 16), { 4, 9 } } };
        warnings.clear();
        const auto kept = flash::guarded_music(16, 50, 0, script, [](int) {}, warn);
        check("three recoveries then music", kept == std::vector<int>({ 4, 9 }) &&
                                                  script.seeds == std::vector<uint64_t>({ 0, 1, 2, 3 }) && warnings.size() == 3);
        Script stuck{ { repeat(9, 16), repeat(9, 16), repeat(9, 16), repeat(9, 16) } };
        bool threw = false;
        try {
            flash::guarded_music(16, 50, 0, stuck, [](int) {}, warn);
        } catch (const std::runtime_error &) {
            threw = true;
        }
        check("fourth trip fails", threw && stuck.seeds.size() == 4);
    }

    // A cancel as a stage returns (the pipeline's check after sample()) releases nothing held and
    // counts no trip, whether the stage ended by itself or on a full run.
    for (const auto & run : { join({ 1, 2 }, repeat(3, 5)), join({ 1, 2 }, repeat(3, 16)) }) {
        Script script{ { run }, 0 };
        std::vector<int> released;
        warnings.clear();
        bool cancelled = false;
        try {
            flash::guarded_music(16, 50, 0, script, [&](int id) { released.push_back(id); }, warn);
        } catch (const Cancelled &) {
            cancelled = true;
        }
        check(run.size() == 7 ? "cancel: held run not flushed" : "cancel: full run not counted",
              cancelled && released.empty() && script.seeds.size() == 1 && warnings.empty());
    }

    // Release trails sampling by music_hold ids, and the rest follows once the stage ends by itself.
    {
        const auto song = fresh(0, 1000);
        std::vector<int> released;
        bool lag = true;
        const auto sampler = [&](uint64_t, int, std::vector<int>, const std::function<bool(int)> & push) {
            for (int i = 0; i < 1000; ++i) lag = push(song[i]) && (int) released.size() == std::max(0, i + 1 - 250) && lag;
        };
        warnings.clear();
        const auto kept = flash::guarded_music(16, 50, 0, sampler, [&](int id) { released.push_back(id); }, warn);
        check("hold: release trails by 250 ids", lag);
        check("hold: the end releases the rest", kept == song && released == song && warnings.empty());
    }

    // The loop rule trips on the 151st repeated pair of the last 250, not on the 150th. A phrase of 100
    // ids repeats its first pair at its 102nd id.
    for (int extra : { 0, 1 }) {
        Script script{ { join(fresh(1000, 300), phrase(0, 100, 251 + extra)), { 7 } } };
        warnings.clear();
        flash::guarded_music(16, 50, 0, script, [](int) {}, warn);
        check(extra ? "loop: 151 repeats trip" : "loop: 150 repeats stand", (int) script.seeds.size() == 1 + extra);
    }

    // A trip drops the whole hold, and the song goes on from the released ids with the next seed and
    // the wider window. The history forgets the dropped pairs, so the same phrase may come once more.
    {
        const auto intro = fresh(1000, 600), again = phrase(0, 100, 250);
        Script script{ { join(intro, phrase(0, 100, 2000)), again } };
        std::vector<int> released;
        warnings.clear();
        const auto kept = flash::guarded_music(16, 50, 10, script, [&](int id) { released.push_back(id); }, warn);
        // Trips at id 600 + 252; 250 of those are held.
        const std::vector<int> resume = join(intro, { 0, 1 });
        check("loop: resumes from the released ids", script.resumes.size() == 2 && script.resumes[1] == resume);
        check("loop: nothing held is released", kept == join(resume, again) && released == kept);
        check("loop: next seed, wider window", script.seeds == std::vector<uint64_t>({ 10, 11 }) &&
                                                   script.windows == std::vector<int>({ 50, 250 }));
        check("loop: one warning with the position", warnings.size() == 1 &&
                  warnings[0].find("repeating a phrase after 602 music tokens (24.1 s)") != std::string::npos);
    }

    // A loop before anything is released starts the music over. No penalty stays no penalty, and a
    // window already wider than the hold is kept.
    for (int window : { 0, 400 }) {
        Script script{ { phrase(0, 20, 2000), { 1, 2, 3 } } };
        warnings.clear();
        const auto kept = flash::guarded_music(16, window, 0, script, [](int) {}, warn);
        check(window ? "loop: a wider window is kept" : "loop: window 0 stays 0",
              script.windows == std::vector<int>({ window, window }) && script.resumes[1].empty() &&
                  kept == std::vector<int>({ 1, 2, 3 }) && warnings.size() == 1);
    }

    // A stuck run is tentative, so it pushes nothing out of the hold: with the phrase before it one
    // repeat short of a loop, the retry's first id trips and still rewinds the whole hold.
    {
        const auto song = join(fresh(1000, 1050), phrase(0, 100, 251));
        Script script{ { join(song, repeat(5000, 250)), { 51 }, { 7 } } };
        std::vector<int> released;
        size_t before_retry = 0;
        const auto sampler = [&](uint64_t seed, int window, std::vector<int> resume, const std::function<bool(int)> & push) {
            if (script.seeds.size() == 1) before_retry = released.size();
            script(seed, window, std::move(resume), push);
        };
        warnings.clear();
        const auto kept = flash::guarded_music(250, 0, 0, sampler, [&](int id) { released.push_back(id); }, warn);
        const std::vector<int> resume(song.begin(), song.begin() + 1302 - 250);
        check("run then loop: the run releases nothing ahead of it", before_retry == 1301 - 249);
        check("run then loop: the run drops alone", script.resumes.size() == 3 && script.resumes[1] == song);
        check("run then loop: the loop drops a whole hold", script.resumes.size() == 3 && script.resumes[2] == resume &&
                  kept == join(resume, { 7 }) && released == kept && warnings.size() == 2);
    }

    // One id held for just under ten seconds without a penalty is not a phrase loop.
    {
        Script script{ { join(fresh(1000, 300), join(repeat(5, 249), { 6 })) } };
        warnings.clear();
        const auto kept = flash::guarded_music(250, 0, 0, script, [](int) {}, warn);
        check("loop: a held id is not a loop", kept == script.runs[0] && script.seeds.size() == 1 && warnings.empty());
    }

    // A loop after three recoveries warns once and the song is kept as sampled.
    {
        const auto loop = phrase(0, 100, 2000);
        Script script{ { loop, repeat(9, 16), loop, loop } };
        std::vector<int> released;
        warnings.clear();
        const auto kept = flash::guarded_music(16, 50, 0, script, [&](int id) { released.push_back(id); }, warn);
        check("loop after three recoveries: the song is kept", kept == join(script.resumes[3], loop) && released == kept);
        check("loop after three recoveries: one more warning", script.seeds == std::vector<uint64_t>({ 0, 1, 2, 3 }) &&
                  warnings.size() == 4 && warnings[3].find("goes on as sampled") != std::string::npos);
        // A stuck run still fails the song, also once loops are no longer judged.
        Script stuck{ { loop, loop, loop, join(loop, repeat(9, 16)) } };
        warnings.clear();
        bool threw = false;
        try {
            flash::guarded_music(16, 50, 0, stuck, [](int) {}, warn);
        } catch (const std::runtime_error &) {
            threw = true;
        }
        check("a stuck run after three recoveries fails", threw && stuck.seeds.size() == 4 && warnings.size() == 4);
    }

    // With the phrase rule off a loop is music, and each id is released as soon as a different one
    // follows. A stuck run is still held, dropped and resampled, with the window as it was.
    {
        const auto loop = phrase(0, 100, 2000);
        Script script{ { join(loop, repeat(500, 40)), { 4, 5, 5 } } };
        std::vector<int> released;
        bool at_once = true;
        const auto sampler = [&](uint64_t seed, int window, std::vector<int> resume, const std::function<bool(int)> & push) {
            size_t sampled = resume.size();
            at_once = at_once && released.size() == sampled;
            script(seed, window, std::move(resume), [&](int id) {
                const bool more = push(id);
                if (++sampled <= loop.size()) at_once = at_once && released.size() == sampled - 1;
                return more;
            });
        };
        warnings.clear();
        const auto kept = flash::guarded_music(16, 50, 10, sampler, [&](int id) { released.push_back(id); }, warn, false);
        check("loop rule off: the loop is kept as sampled", kept == join(loop, { 4, 5, 5 }) && released == kept);
        check("loop rule off: no 250-id lag", at_once);
        check("loop rule off: only the stuck run trips", script.seeds == std::vector<uint64_t>({ 10, 11 }) &&
                  script.windows == std::vector<int>({ 50, 50 }) && script.resumes[1] == loop && warnings.size() == 1 &&
                  warnings[0].find("token 500 16 times in a row after 2000 music tokens") != std::string::npos);
        Script stuck{ { repeat(9, 16), repeat(9, 16), repeat(9, 16), repeat(9, 16) } };
        bool threw = false;
        try {
            flash::guarded_music(16, 50, 0, stuck, [](int) {}, warn, false);
        } catch (const std::runtime_error &) {
            threw = true;
        }
        check("loop rule off: the fourth stuck run fails", threw && stuck.seeds.size() == 4);
    }

    {
        // Tokens 10 and 11 are music and 7 is a stop; the stage never offers 8 and 9.
        const FlashRecipe music{ 0, 0, 1.0, 1.0, 1.0, 10, 11, -1, -1, { 7 } };
        LmCfgExtras mask;
        mask.min_p = 0.05f;
        const auto guide = [&](std::vector<float> c, std::vector<float> u, const LmCfgExtras & extras) {
            flash_guide(music, 7, c, u, 2, extras);
            return c;
        };
        const auto same = [](float a, float b) { return std::fabs(a - b) < 1e-4f; };
        const float no = -30;  // a stop too unlikely to matter
        auto out = guide({ no, no, no, 4, 0 }, { no + 5, no, no, 9, 5 }, mask);
        check("guidance: the same odds at another offset change nothing", same(out[3], 4) && same(out[4], 0));
        // The score doubles down on 10. 11 is under the mask, so it keeps its logit.
        out = guide({ no, no, no, 4, 0 }, { no + 5, no, no, 6, 5 }, mask);
        check("guidance: the mask guides the likely row and keeps the other", out[3] > 4.1f && same(out[4], 0));
        // 11 is inside the mask here, and a row that is never offered can't push it out.
        const auto alone = guide({ no, no, no, 4, 3 }, { no, no, no, 4, 4 }, mask);
        out = guide({ no, 50, 50, 4, 3 }, { no, 80, 0, 4, 4 }, mask);
        check("guidance: rows never offered don't reach the mask or the normaliser",
              same(alone[3] - alone[4], 2) && same(out[3], alone[3]) && same(out[4], alone[4]));
        out = guide({ 1, 2, 3, 4, 0 }, { 0, 1, 1, 9, 5 }, {});
        check("guidance: without a mask it is u + w * (c - u) as is", out == std::vector<float>({ 2, 3, 5, -1, -5 }));
    }

    printf("%s\n", failures ? "FAILED" : "ALL PASS");
    return failures ? 1 : 0;
}
