# usage: python3 -I build.py  (qrcode-generator 1.4.4 の qrcode.js を同ディレクトリの qrcode.js に置く)
import os
d = os.path.dirname(os.path.abspath(__file__))
s = open(d + '/src.html').read()
q = open(d + '/qrcode.js').read()
open(d + '/../index.html', 'w').write(s.replace('/*QRLIB*/', q.replace('</script', '<\\/script')))
