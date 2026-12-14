# A hook of the scan scripts of OWASP ZAP (zap-api-scan.py --hook): before
# ZAP shuts down, prints what it sent to the GraphQL path, by the status of
# the answer, with a few request bodies of each status. So the log of a scan
# shows what the scanner generated and what it attacked with, which the log
# of the server, that holds no body, cannot.
#
# The database of the scan lives for one run, and the bodies are the
# scanner's own, so nothing here is a secret.

SAMPLES_OF_A_STATUS = 4
# The operations ZAP generates from the schema are the first it sends.
FIRST_REQUESTS = 30
LENGTH_OF_A_SAMPLE = 400
PAGE = 200

target_of_the_scan = None


def zap_started(zap, target):
    global target_of_the_scan
    target_of_the_scan = target


def zap_pre_shutdown(zap):
    if target_of_the_scan is None:
        return
    counts = {}
    samples = {}
    first = []
    with_variables = []
    start = 0
    while True:
        # Every message ZAP kept, not only those under the target: it files some elsewhere.
        messages = zap.core.messages(start=start, count=PAGE)
        if not isinstance(messages, list) or len(messages) == 0:
            break
        for message in messages:
            first_line = message.get('responseHeader', '').split('\r\n', 1)[0].split(' ')
            status = first_line[1] if len(first_line) > 1 else 'none'
            counts[status] = counts.get(status, 0) + 1
            kept = samples.setdefault(status, [])
            body = message.get('requestBody', '')
            if body == '':
                continue
            if 'variables' in body and len(with_variables) < FIRST_REQUESTS:
                with_variables.append(status + ' ' + body)
            if len(first) < FIRST_REQUESTS:
                first.append(status + ' ' + body)
            # Not the first few only: the generated operations come first, the attacks later.
            if len(kept) < SAMPLES_OF_A_STATUS and counts[status] in (1, 2, 20, 200):
                kept.append(body)
        start += len(messages)
    print('What ZAP sent to ' + target_of_the_scan + ':')
    print('  The first ' + str(len(first)) + ' requests with a body, with the status of the answer:')
    for body in first:
        print('    ' + shortened(body))
    print('  The first ' + str(len(with_variables)) + ' requests with variables:')
    for body in with_variables:
        print('    ' + shortened(body))
    print('  ZAP kept ' + str(start) + ' messages of ' + str(zap.core.number_of_messages()) + '.')
    log_of_zap()
    for status in sorted(counts):
        print('  ' + status + ': ' + str(counts[status]) + ' requests. A sample:')
        for body in samples[status]:
            print('    ' + shortened(body))


def log_of_zap():
    # What ZAP itself logged about GraphQL, and its errors: why it generated nothing, when it did not.
    import glob
    for name in glob.glob('/home/zap/.ZAP*/zap.log') + glob.glob('/zap/zap.log'):
        try:
            with open(name, encoding='utf-8', errors='replace') as log:
                lines = [line.rstrip() for line in log if 'raphql' in line or ' ERROR ' in line or ' WARN ' in line]
        except OSError:
            continue
        print('  From ' + name + ', ' + str(len(lines)) + ' lines on GraphQL, warnings and errors; the last of them:')
        for line in lines[-25:]:
            print('    ' + shortened(line))


def shortened(body):
    line = ' '.join(body.split())
    if len(line) > LENGTH_OF_A_SAMPLE:
        line = line[:LENGTH_OF_A_SAMPLE] + ' ... (' + str(len(line)) + ' characters)'
    return line
