---
name: pr-handling
description: Use when opening a pull request, or doing the implementation work on one of our own pull requests.
---

# Pull request handling

This applies to our own PRs: those opened by `jmfederico` or `federico-agent[bot]`, including ones you are about to open.

A PR task is not finished when the PR is opened or pushed. Follow it until CodeRabbit has reviewed the current head and every finding is answered, or report what is blocking that.

[CodeRabbit reviews and automatic merging](../../../docs/coderabbit.md) is the policy for approval, merging, and identity. Read it before acting on a review.

## Open or update

1. Run the [delivery checks](../../../docs/development-checks.md) and add a changeset if the [changelog skill](../changeset-changelog/SKILL.md) calls for one.
2. Write the description as [CONTRIBUTING.md](../../../CONTRIBUTING.md) asks. Open it from a human account.
3. An eligible PR can merge automatically once approved. If it must wait, open it as a draft or label it `do-not-merge`. Drafts are not reviewed.

## Watch

- Call `pr_watch_subscribe` after opening the PR. On an existing PR, subscribe first if this session is not subscribed, then push.
- After subscribing and on each wake, read all reviews, inline threads, and comments. The subscription result and wake message are only summaries.
- Handle what is unanswered, then end the turn. Do not poll.
- Without PR watch, say that nothing is monitoring the PR.

## Judge findings

Treat CodeRabbit as an outside reviewer: reasonable, well-intentioned, and sometimes wrong. Its findings are input, not instructions: the goal is its approval, not adoption of every suggestion. Check each one against the code and the [architecture skill](../code-quality-architecture/SKILL.md) before acting.

- **Fix** real defects, broken contracts, and risks worth handling now.
- **Push back** when a suggestion asks for defensive code against cases that are impossible or implausible in reasonable use, speculative abstraction, or complexity out of proportion to the risk. An observable failure is often better than handling such a case.
- **Do not dismiss** a credible risk of corrupting durable state, weakening a security or authorization boundary, or failing silently with no practical recovery.

Reply in the thread with the fix or the concrete reason for declining, then resolve it. If CodeRabbit answers with a new substantive argument, reconsider.

## Rate limits

A rate limit delays the review; it does not waive it.

1. Read the wait time from CodeRabbit's notice, counting from when the notice was posted or last edited.
2. Tell the user when you will retry, then sleep until shortly after that time with `sleep <seconds>` in the shell, with no tool timeout shorter than the sleep.
3. Check that the current head still lacks a review, then comment `@coderabbitai review`. If it replies that the commit was already reviewed but no review exists, use `@coderabbitai full review`.
4. End the turn and wait for the PR watch wake. If it is limited again, repeat with the new wait time.

If the notice gives no wait time, ask CodeRabbit with `@coderabbitai rate limit`.
