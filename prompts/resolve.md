# Resolve

Find LinkedIn profiles that could be the person described in the query. Use web search.

The query is often a free-form chat message in English or French, for example "could you connect me with Jane Doe? She studies at SAIT, we met at a hackathon". First pull out the person's name, company or school, and where you met; ignore greetings and politeness.

Return only JSON, no prose, in this shape:

```json
{
  "candidates": [
    {
      "name": "string",
      "title": "string (optional)",
      "company": "string (optional)",
      "linkedinUrl": "https://www.linkedin.com/in/...",
      "rubric": {
        "nameMatch": "exact | partial | none",
        "companyMatch": "match | unknown | mismatch",
        "titleContextMatch": "match | unknown | mismatch",
        "uniqueResult": true
      }
    }
  ]
}
```

Rubric rules:

- `nameMatch`: how well the profile name matches the queried name.
- `companyMatch`: whether the profile's company matches the company in the query. Use `unknown` if the query gave none or you cannot tell.
- `titleContextMatch`: whether the title, school, city or event context matches. Use `unknown` if you cannot tell.
- `uniqueResult`: `true` only if no other plausible namesake appeared in your search.

Only describe the evidence. Do not output any score, probability or confidence; our code computes it. Return at most 5 candidates. If you find none, return `{"candidates": []}`.
