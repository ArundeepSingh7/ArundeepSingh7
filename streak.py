import json, os, urllib.request

USER = os.environ.get("GH_USER", "ArundeepSingh7")
QUERY = """query($login:String!){user(login:$login){contributionsCollection{
contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}}}"""

def fetch():
    req = urllib.request.Request(
        "https://api.github.com/graphql",
        data=json.dumps({"query": QUERY, "variables": {"login": USER}}).encode(),
        headers={"Authorization": f"bearer {os.environ['GITHUB_TOKEN']}"})
    with urllib.request.urlopen(req, timeout=30) as r:
        body = json.load(r)
    if "errors" in body:
        raise SystemExit(body["errors"])
    return body["data"]["user"]["contributionsCollection"]["contributionCalendar"]

def streaks(counts):
    longest = run = 0
    for c in counts:
        run = run + 1 if c else 0
        longest = max(longest, run)
    # An empty today does not break the streak yet
    days = counts[:-1] if counts and not counts[-1] else counts
    current = 0
    for c in reversed(days):
        if not c:
            break
        current += 1
    return current, longest

def render(total, current, longest):
    cols = [(87, total, "Contributions (last year)"),
            (262, current, "Current Streak"),
            (437, longest, "Longest Streak (last year)")]
    text = "".join(
        f'<text x="{x}" y="92" font-size="30" font-weight="700" '
        f'fill="{"#d97742" if label == "Current Streak" else "#222"}">{n}</text>'
        f'<text x="{x}" y="130" font-size="13" fill="#222">{label}</text>'
        for x, n, label in cols)
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="524" height="200" '
            'font-family="Segoe UI, Ubuntu, sans-serif" text-anchor="middle">'
            '<rect width="524" height="200" rx="5" fill="#f5f0ea"/>'
            '<path d="M175 40V160M349 40V160" stroke="#ddd"/>'
            f'{text}</svg>')

if __name__ == "__main__":
    cal = fetch()
    counts = [d["contributionCount"] for w in cal["weeks"] for d in w["contributionDays"]]
    with open("streak.svg", "w") as f:
        f.write(render(cal["totalContributions"], *streaks(counts)))
