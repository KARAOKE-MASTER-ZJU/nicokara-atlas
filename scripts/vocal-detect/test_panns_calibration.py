import unittest
from evaluate_panns_100 import fit, metrics, predict
from benchmark_panns_100 import harmony


class CalibrationChecks(unittest.TestCase):
    def rows(self,on,off):
        return [{'referenceTag':label,'mean':score,'p90':score,'processingSeconds':1}
                for label,scores in [('on',on),('off',off)] for score in scores]

    def test_separated_scores_leave_a_review_interval(self):
        parameters,stats=fit(self.rows([.1,.2],[.001,.002]),'mean')
        self.assertLess(.002,parameters['offThreshold'])
        self.assertLess(parameters['offThreshold'],parameters['onThreshold'])
        self.assertLess(parameters['onThreshold'],.1)
        self.assertEqual(stats['wrongAutomaticCount'],0)
        self.assertEqual(stats['coverage'],1)
        self.assertEqual(predict(None,parameters),'review')

    def test_overlapping_scores_abstain(self):
        parameters,stats=fit(self.rows([.01,.2],[.001,.05]),'mean')
        self.assertEqual(stats['wrongAutomaticCount'],0)
        self.assertEqual(stats['reviewCount'],2)
        self.assertEqual(stats['coverage'],.5)
        self.assertEqual(predict(.03,parameters),'review')

    def test_holdout_errors_are_counted_without_retuning(self):
        parameters,_=fit(self.rows([.1,.2],[.001,.002]),'mean')
        stats=metrics(self.rows([.0001],[.9]),parameters)
        self.assertEqual(stats['onMisses'],1)
        self.assertEqual(stats['offFalseOns'],1)

    def test_harmony_negation(self):
        self.assertTrue(harmony('off vocal コーラスあり'))
        self.assertTrue(harmony('伴奏，带和声'))
        self.assertFalse(harmony('off vocal コーラスなし'))
        self.assertFalse(harmony('without backing vocals'))


if __name__=='__main__':
    unittest.main()
