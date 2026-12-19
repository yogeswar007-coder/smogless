"""Build a single CloudFormation upload for the synthetic demo."""
from pathlib import Path
import json
import re
import textwrap

root = Path(__file__).resolve().parent.parent
backend = root / 'backend'
template = (root / 'infra/template.yaml').read_text().replace('    CodeUri: ../backend/\n', '')
template = template.replace("        Replays:\n          Type: HttpApi\n          Properties: {ApiId: !Ref Http, Path: /v1/replays, Method: GET}\n", "")
fixture = (backend / 'fixtures/synthetic.json').read_text()
for module in ['http', 'ingest_handler']:
    parts = ['cache', 'adapters', 'synthetic', 'service', module]
    code = '\n'.join((backend / 'api' / (name + '.py')).read_text() for name in parts)
    code = re.sub(r'^from \..*$', '', code, flags=re.M)
    code = code.replace('cache = connect()', '''from types import SimpleNamespace
adapters = SimpleNamespace(fetch=fetch, candidates=candidates, score=score, rank=rank)
cache = connect()''')
    code = code.replace('json.loads(path.read_text())', 'json.loads(' + repr(fixture) + ')')
    inline = '      Handler: index.handler\n      InlineCode: |\n' + textwrap.indent(code.rstrip(), '        ')
    template = template.replace('      Handler: api.' + module + '.handler', inline)
    env = {'__file__': '/var/task/index.py'}
    exec(compile(code, 'index.py', 'exec'), env)
    if module == 'http':
        for method, path in [('POST','compare'), ('GET','context')]:
            result = env['handler']({'requestContext':{'http':{'method':method}}, 'rawPath':'/v1/'+path,
                'queryStringParameters':{'data_mode':'synthetic'}, 'body':(backend/'fixtures/request.json').read_text()})
            assert result['statusCode'] == 200
            if method == 'POST':
                assert len(json.loads(result['body'])['options']) == 8
(root / 'smogless-console.yaml').write_text(template)
