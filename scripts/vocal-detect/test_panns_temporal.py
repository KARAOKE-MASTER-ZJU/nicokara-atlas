import unittest
from try_panns_combinations import temporal_features,apply,find_rule


class TemporalChecks(unittest.TestCase):
    def window(self,second,score=.1,rms=-20):
        return {'seconds':second,'Singing':score,'rmsDb':rms}

    def test_silence_and_missing_seconds_break_continuity(self):
        result=temporal_features([self.window(0),self.window(1,rms=-60),self.window(2),self.window(5)],6,.05)
        self.assertEqual(result['activeSeconds'],3)
        self.assertEqual(result['singingSeconds'],3)
        self.assertEqual(result['coverage'],1)
        self.assertEqual(result['longestRunSeconds'],1)

    def test_fractional_tail_and_below_threshold(self):
        result=temporal_features([self.window(0),self.window(1,score=.01),self.window(2)],2.4,.05)
        self.assertAlmostEqual(result['activeSeconds'],2.4)
        self.assertAlmostEqual(result['singingSeconds'],1.4)
        self.assertAlmostEqual(result['coverage'],1.4/2.4)
        self.assertEqual(result['longestRunSeconds'],1)

    def test_real_continuity_crosses_model_chunk_boundary(self):
        result=temporal_features([self.window(9),self.window(10)],11,.05)
        self.assertEqual(result['longestRunSeconds'],2)

    def test_original_decision_is_preserved(self):
        rows=[{'baseline':'off','mean':.003,'temporal':[{'coverage':1,'longestRunSeconds':100}]},
              {'baseline':'review','mean':.02,'temporal':[{'coverage':.8,'longestRunSeconds':40}]}]
        parameters={'thresholdIndex':0,'onRule':{'meanThreshold':.01,'coverageThreshold':.5,'runThresholdSeconds':20},'offRule':None}
        self.assertEqual(apply(rows,parameters),['off','on'])

    def test_cannot_fit_without_opposing_review_examples(self):
        rows=[{'baseline':'review','mean':.02,'referenceTag':'on',
               'temporal':[{'coverage':.8,'longestRunSeconds':40}]} for _ in range(4)]
        rule,support=find_rule(rows,0,'on',{'offThreshold':.0045,'onThreshold':.03})
        self.assertIsNone(rule)
        self.assertEqual(support,0)


if __name__=='__main__':
    unittest.main()
