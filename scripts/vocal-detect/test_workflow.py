import unittest
from workflow import eligible, classify, listening_points


class WorkflowTests(unittest.TestCase):
    def test_exact_selection(self):
        for tags, expected in [(['vocal-unmarked'], True), ([], False),
                               (['vocal-unmarked', 'pending-review'], False),
                               (['vocal-unmarked', 'on'], False), (['vocal-unmarked', 'off'], False)]:
            self.assertEqual(eligible({'tagIds': tags}), expected)

    def test_signal_and_silence(self):
        frame = lambda ratio: {'mixDb': -15, 'vocalRatioDb': ratio}
        self.assertEqual(classify([frame(-8)] * 30, -18)['result'], 'on')
        self.assertEqual(classify([frame(-35)] * 30, -18)['result'], 'off')
        with self.assertRaises(ValueError):
            classify([{'mixDb': -100, 'vocalRatioDb': -5}] * 30, -18)

    def test_instrumental_intro_does_not_hide_sustained_vocals(self):
        frames = [{'mixDb': -15, 'vocalRatioDb': ratio} for ratio in [-40] * 10 + [-8] * 20]
        self.assertEqual(classify(frames, -18)['result'], 'on')

    def test_listening_excludes_silence_and_spaces_samples(self):
        frames = [{'seconds': i, 'mixDb': -80 if i == 0 else -15, 'vocalRatioDb': -i} for i in range(40)]
        self.assertEqual(listening_points(frames), [1, 11, 21, 31])


if __name__ == '__main__':
    unittest.main()
