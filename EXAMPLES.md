# Browser Capture CLI - Usage Examples

## Basic Commands

### Crawl
```bash
npm run crawl -- example                           # Basic crawl
npm run crawl -- example --max-depth 3             # Limit depth
npm run crawl -- example --output data/urls.txt    # Custom output
```

### Capture Screenshots
```bash
npm run capture -- example                                    # Single viewport
npm run capture -- example --viewports desktop,mobile,tablet  # Multiple viewports
npm run capture -- example --source file --input data/urls.txt # From file
```

---

## Common Workflows

### Full Site Capture
```bash
# 1. Crawl
npm run crawl -- example --max-depth 2 --output data/urls.txt

# 2. Screenshots
npm run capture -- example --source file --input data/urls.txt --viewports desktop,mobile
```

### Visual Regression Testing
```bash
npm run capture -- example --output output/before --viewports desktop
# Make changes to site
npm run capture -- example --output output/after --viewports desktop
```

---

## Configuration Examples

### E-commerce Site
```typescript
// src/config/sites.ts
ecommerce: {
  name: 'ecommerce',
  baseUrl: 'https://shop.example.com',
  maxDepth: 3,
  allowedPaths: ['/products', '/categories'],
  excludedPaths: ['/checkout', '/cart', '/account'],
  crawlDelay: 2000,
}
```

### Documentation Site
```typescript
docs: {
  name: 'docs',
  baseUrl: 'https://docs.example.com',
  maxDepth: 5,
  allowedPaths: ['/docs'],
  excludedPaths: ['/api', '/admin'],
  crawlDelay: 500,
}
```

---

## Tips

### Organize Outputs by Date
```bash
npm run capture -- example --output "output/$(date +%Y-%m-%d)"
```

### Filter URLs
```bash
npm run crawl -- example --output data/all-urls.txt
grep "/blog/" data/all-urls.txt > data/blog-urls.txt
npm run capture -- example --source file --input data/blog-urls.txt
```

### Batch Processing Script
```bash
#!/bin/bash
sites=("example" "docs" "blog")
for site in "${sites[@]}"; do
  npm run crawl -- "$site"
  npm run capture -- "$site" --source file --input data/urls.txt
done
```

---

## Troubleshooting

| Problem | Solution |
|---------|----------|
| Too many URLs | Reduce `--max-depth` or add `excludedPaths` |
| Missing content | Increase `navigationTimeout` in config |
| Chrome not found / fails to launch | Reinstall: `npx puppeteer browsers install chrome` |
