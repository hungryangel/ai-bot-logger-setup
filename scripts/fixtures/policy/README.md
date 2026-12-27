# policy_watch replay fixtures (synthetic)

run1 = baseline. IP feeds are the receiver test fixtures. Document pages are synthetic HTML, not copies of vendor pages.
run2 = GPTBot feed +1/−1 prefix, PerplexityBot feed returns HTML, the OpenAI page names a fictional `ExampleAI-User`, the Perplexity page drops `Perplexity-User`, the Common Crawl page is unreachable.
run3 = same as run2 (second consecutive failure escalates; unchanged inputs stay stable).
